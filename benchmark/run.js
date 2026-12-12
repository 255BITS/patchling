/**
 * Deterministic-apply benchmark.
 *
 * Score the strict applier (default) or all of smartapply's deterministic steps.
 * The original generator labels and the manually reviewed expectations are
 * reported separately. Per-file outcomes:
 *   - clean-correct: applied with no LLM and matched the expected output
 *   - clean-wrong:   applied with no LLM but produced WRONG output (silent
 *                    corruption — the dangerous case worth watching)
 *   - refused:       conflicting file operation, no LLM request
 *   - fallback:      could not apply (returned null) -> would call the LLM
 *
 * Counts are reported per file and per example, broken down by category, plus
 * how the deterministic outcome lines up with each example's `expectFallback`
 * label from the generator.
 *
 * Usage: node benchmark/run.js [--smart] [--reviewed] [path-to-corpus.json]
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { parseDiffPerFile, applyPatchToFile, applyAdaptedIdentifiers, applyChangesOnly, fileOperation } from '../src/applydiff.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const smart = args.includes('--smart');
const reviewed = args.includes('--reviewed');
const corpusPath = resolve(args.find(arg => !arg.startsWith('--')) || join(__dirname, 'diff-corpus.json'));
const reviewedCases = new Map();
if (reviewed) {
  const fixture = new URL('../test/fixtures/parity/smartapply-fast-paths.json', import.meta.url);
  for (const row of JSON.parse(readFileSync(fixture, 'utf8')).cases) reviewedCases.set(row.id, row);
}


const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
const examples = Array.isArray(corpus) ? corpus : corpus.examples;
if (!Array.isArray(examples)) {
  console.error('Corpus must be an array of examples or { examples: [...] }');
  process.exit(1);
}

const normalize = (s) => {
  // The deterministic applier normalizes a trailing newline; compare modulo a
  // single optional trailing newline so we measure semantic, not byte, parity.
  return (s ?? '').replace(/\n+$/, '\n').replace(/\n$/, '');
};

const FILE = { cleanCorrect: 0, cleanWrong: 0, refused: 0, fallback: 0 };
const byCategory = new Map();
const exampleOutcomes = { allCleanCorrect: 0, anyFallback: 0, anyRefused: 0, anyWrong: 0 };
const wrongSamples = [];

function catBucket(cat) {
  if (!byCategory.has(cat)) {
    byCategory.set(cat, { cleanCorrect: 0, cleanWrong: 0, refused: 0, fallback: 0, files: 0 });
  }
  return byCategory.get(cat);
}

for (const ex of examples) {
  const cat = ex.category || 'unknown';
  const bucket = catBucket(cat);
  const patches = parseDiffPerFile(ex.diff);
  const result = { ...(ex.original || {}) };

  let exRefused = false;
  let exFallback = false;
  let exWrong = false;

  for (const [path, patch] of patches) {
    bucket.files += 1;

    const original = Object.hasOwn(result, path) ? result[path] : undefined;
    const operation = fileOperation(original, patch);
    if (operation === 'conflict') {
      FILE.refused += 1;
      bucket.refused += 1;
      exRefused = true;
      continue;
    }
    if (operation === 'delete') {
      delete result[path];
      const stillThere = Object.prototype.hasOwnProperty.call(ex.expected || {}, path);
      if (stillThere) {
        FILE.cleanWrong += 1;
        bucket.cleanWrong += 1;
        exWrong = true;
      } else {
        FILE.cleanCorrect += 1;
        bucket.cleanCorrect += 1;
      }
      continue;
    }

    let applied = operation === 'keep' ? original : applyPatchToFile(original ?? '', patch);
    if (applied === null && smart) {
      applied = applyAdaptedIdentifiers(original ?? '', patch) ?? applyChangesOnly(original ?? '', patch);
    }

    if (applied === null) {
      FILE.fallback += 1;
      bucket.fallback += 1;
      exFallback = true;
      continue;
    }

    result[path] = applied;
    let want = (ex.expected || {})[path];
    const review = reviewedCases.get(ex.name);
    if (review) {
      // Shared fixtures use f.txt as the path. Verify the original and the
      // complete hunk body before applying a reviewed expectation.
      const [, fixturePatch] = parseDiffPerFile(review.diff)[0];
      if (original !== review.original ||
          patch.slice(patch.indexOf('@@')) !== fixturePatch.slice(fixturePatch.indexOf('@@'))) {
        throw new Error(`Reviewed fixture no longer matches ${ex.name} / ${path}`);
      }
      want = review.expected;
    }
    if (normalize(applied) === normalize(want)) {
      FILE.cleanCorrect += 1;
      bucket.cleanCorrect += 1;
    } else {
      FILE.cleanWrong += 1;
      bucket.cleanWrong += 1;
      exWrong = true;
      if (wrongSamples.length < 8) {
        wrongSamples.push({ name: ex.name, path, expectFallback: ex.expectFallback });
      }
    }
  }

  if (exRefused) exampleOutcomes.anyRefused += 1;
  if (exRefused !== Boolean(ex.refused)) {
    console.error(`Unexpected refusal outcome for ${ex.name}: ${exRefused}`);
    process.exitCode = 1;
  }
  if (exFallback) exampleOutcomes.anyFallback += 1;
  if (exWrong) exampleOutcomes.anyWrong += 1;
  if (!exRefused && !exFallback && !exWrong) exampleOutcomes.allCleanCorrect += 1;
}

const totalFiles = FILE.cleanCorrect + FILE.cleanWrong + FILE.refused + FILE.fallback;
const pct = (n, d) => (d ? ((100 * n) / d).toFixed(1) + '%' : '—');

console.log(`\nCorpus: ${examples.length} examples, ${totalFiles} file-patches`);
console.log(`Source: ${corpusPath}`);
console.log(`Strategy: ${smart ? 'strict, rename, changes-only' : 'strict'}; expectations: ${reviewed ? 'reviewed' : 'original'}\n`);

console.log('Per-file deterministic outcome:');
console.log(`  clean-correct : ${FILE.cleanCorrect}  (${pct(FILE.cleanCorrect, totalFiles)})`);
console.log(`  clean-WRONG   : ${FILE.cleanWrong}  (${pct(FILE.cleanWrong, totalFiles)})`);
console.log(`  refused       : ${FILE.refused}  (${pct(FILE.refused, totalFiles)})`);
console.log(`  fallback->LLM : ${FILE.fallback}  (${pct(FILE.fallback, totalFiles)})\n`);

console.log('Per-example outcome:');
console.log(`  fully clean & correct (no LLM) : ${exampleOutcomes.allCleanCorrect}  (${pct(exampleOutcomes.allCleanCorrect, examples.length)})`);
console.log(`  refused a conflicting change   : ${exampleOutcomes.anyRefused}  (${pct(exampleOutcomes.anyRefused, examples.length)})`);
console.log(`  needed >=1 LLM fallback        : ${exampleOutcomes.anyFallback}  (${pct(exampleOutcomes.anyFallback, examples.length)})`);
console.log(`  had >=1 silent wrong apply     : ${exampleOutcomes.anyWrong}  (${pct(exampleOutcomes.anyWrong, examples.length)})\n`);

console.log('By category (files):');
const rows = [...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0]));
console.log('  ' + 'category'.padEnd(24) + 'files  correct  wrong  refused  fallback');
for (const [cat, b] of rows) {
  console.log(
    '  ' +
      cat.padEnd(24) +
      String(b.files).padStart(5) +
      String(b.cleanCorrect).padStart(9) +
      String(b.cleanWrong).padStart(7) +
      String(b.refused).padStart(9) +
      String(b.fallback).padStart(10),
  );
}

if (reviewed && FILE.cleanWrong) process.exitCode = 1;

if (wrongSamples.length) {
  console.log('\nSample results that differ from the selected expectations:');
  if (!reviewed && smart && !args.some(arg => !arg.startsWith('--'))) {
    console.log('Run node benchmark/run.js --smart --reviewed to check the reviewed labels for the bundled corpus.');
  }
  for (const w of wrongSamples) {
    console.log(`  - ${w.name} :: ${w.path}  (author expectFallback=${w.expectFallback})`);
  }
}
console.log('');
