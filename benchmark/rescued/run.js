import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { applyDiff, smartapply, callLlmForApply, SmartApplyError } from '../../src/index.js';
import { callLlm } from '../../src/llm.js';

const directory = dirname(fileURLToPath(import.meta.url));
// This commit includes the scorer and recordings as well as the exact
// source tree measured at 1c6fe10927. No network or branch change is needed.
const reference = 'f2585f3431380fcb585fe2857afbc4ea91521fda';
const model = 'qwen-coder-1.5b';
const json = name => JSON.parse(readFileSync(join(directory, name), 'utf8'));
const tools = {
  git: 'git apply',
  patch: 'GNU patch --fuzz=2',
  applyDiff: 'applyDiff',
  smartapply: 'smartapply',
};

export function score(original, expected, actual, rejected) {
  if (rejected) return isDeepStrictEqual(original, actual) ? 'refused' : 'wrong';
  return isDeepStrictEqual(expected, actual) ? 'correct' : 'wrong';
}

function safePath(path) {
  if (!path.split('/').every(part => /^[\w-][\w.-]*$/.test(part) && part !== '__proto__')) {
    throw new Error(`Unsafe fixture path: ${JSON.stringify(path)}`);
  }
}

function readTree(directory, root = directory, files = {}) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) readTree(path, root, files);
    else if (entry.isFile()) files[relative(root, path)] = readFileSync(path, 'utf8');
    else throw new Error(`Unexpected fixture output type at ${entry.name}`);
  }
  return files;
}

// All corpus entries are single-file text edits. Reject filesystem metadata
// operations before passing anything to a native utility.
function stripLevel(patch) {
  if (/^(?:GIT binary patch|(?:new|deleted) file mode|(?:old|new) mode|(?:rename|copy) (?:from|to)|Index:|\*\*\* )/m.test(patch)) {
    throw new Error('Unexpected patch metadata');
  }
  const pairedPrefix = /^--- a\/[^\n]+\n\+\+\+ b\//m.test(patch);
  const gitHeader = /^diff --git a\/\S+ b\/\S+$/m.test(patch);
  for (const match of patch.matchAll(/^(?:---|\+\+\+)[ \t]+(\S+)|^diff --git (\S+) (\S+)/gm)) {
    for (const path of match.slice(1).filter(Boolean)) safePath(path);
  }
  return pairedPrefix || gitHeader || /^\+\+\+ b\//m.test(patch) ? '-p1' : '-p0';
}

export function nativeTool(tool, example) {
  const strip = stripLevel(example.patch);
  const args = tool === 'git'
    ? ['apply', strip, '--whitespace=nowarn', '-']
    : ['--unified', strip, '--batch', '--forward', '--fuzz=2', '--no-backup-if-mismatch', '--reject-file=-'];
  const scratch = mkdtempSync(join(tmpdir(), 'patchling-rescued-'));
  try {
    for (const [path, text] of Object.entries(example.original)) {
      safePath(path);
      mkdirSync(dirname(join(scratch, path)), { recursive: true });
      writeFileSync(join(scratch, path), text);
    }
    const result = spawnSync(tool, args, {
      cwd: scratch, input: example.patch, encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH, LC_ALL: 'C', HOME: scratch, GIT_CONFIG_NOSYSTEM: '1',
        GIT_CEILING_DIRECTORIES: dirname(scratch) },
    });
    if (result.error) throw result.error;
    if (result.signal) throw new Error(`${tool} terminated by ${result.signal}`);
    return score(example.original, example.expected, readTree(scratch), result.status !== 0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function measure(example, replies, used, localUrl) {
  let fallback = false;
  async function completion(request) {
    fallback = true;
    const { model, messages, temperature, maxTokens } = request;
    const key = createHash('sha256').update(JSON.stringify([model, messages, temperature, maxTokens])).digest('hex');
    used.add(key);
    if (!Object.hasOwn(replies, key)) {
      if (!localUrl) throw new Error(`Missing recorded model request for ${example.id}: ${key}. ` +
        'Run node benchmark/rescued/run.js --reference for the historical measurement. ' +
        'Use node benchmark/compare/run.js benchmark/rescued/corpus.json for this checkout without a model.');
      const response = await callLlm({ ...request, baseUrl: localUrl, apiKey: 'local',
        fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error' }) });
      replies[key] = response.choices[0].message.content;
    }
    return { choices: [{ message: { content: replies[key] } }] };
  }
  const { original, patch, expected } = example;
  const applied = applyDiff(original, patch);
  let smart;
  try {
    const files = await smartapply(patch, original, {
      model, maxTokens: 4096,
      callLlmForApply: (path, text, diff, model, opts) =>
        callLlmForApply(path, text, diff, model, { ...opts, callLlm: completion, apiKey: 'local' }),
    });
    smart = score(original, expected, files, false);
  } catch (error) {
    if (!(error instanceof SmartApplyError)) throw error;
    smart = 'refused';
  }
  return {
    id: example.id, cohort: example.provenance.source === 'generateDiff' ? 'controlled' : 'archive',
    git: nativeTool('git', example), patch: nativeTool('patch', example),
    applyDiff: score(original, expected, applied.files, !applied.changed), smartapply: smart, fallback,
  };
}

function localEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) {
    throw new Error('Recording requires an explicit http://127.0.0.1 endpoint');
  }
  return url.href;
}

function replayReference(asJson) {
  const root = join(directory, '../..');
  const scratch = mkdtempSync(join(tmpdir(), 'patchling-reference-'));
  try {
    const archive = spawnSync('git', ['archive', '--format=tar', reference, 'package.json', 'src', 'benchmark/rescued'],
      { cwd: root, maxBuffer: 16 * 1024 * 1024 });
    if (archive.error) throw archive.error;
    if (archive.status !== 0) throw new Error(`Cannot read reference commit ${reference}. Use a full Git checkout with that commit available.`);
    execFileSync('tar', ['-xf', '-'], { cwd: scratch, input: archive.stdout });
    console.error(`Replaying the recorded benchmark at ${reference} in a temporary directory.`);
    execFileSync(process.execPath, ['benchmark/rescued/run.js', ...(asJson ? ['--json'] : [])],
      { cwd: scratch, stdio: 'inherit' });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main(args) {
  if (args[0] === '--reference' && (args.length === 1 || (args.length === 2 && args[1] === '--json'))) {
    return replayReference(args[1] === '--json');
  }
  const record = args[0] === '--record-local' && args.length === 2;
  if (args.length && !record && !(args.length === 1 && args[0] === '--json')) {
    throw new Error('Usage: node benchmark/rescued/run.js [--reference] [--json] or --record-local http://127.0.0.1:PORT/v1');
  }
  for (const cmd of ['git', 'patch']) {
    const version = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (version.error) throw version.error;
    if (version.status !== 0 || (cmd === 'patch' && !version.stdout.startsWith('GNU patch '))) {
      throw new Error(`This benchmark requires ${cmd === 'patch' ? 'GNU patch' : 'Git'}`);
    }
  }
  const examples = json('corpus.json');
  const repliesFile = join(directory, 'replies.json');
  const replies = record && !existsSync(repliesFile) ? {} : json('replies.json');
  const used = new Set();
  const localUrl = record ? localEndpoint(args[1]) : undefined;
  const results = [];
  for (let i = 0; i < examples.length; i += 4) {
    results.push(...await Promise.all(examples.slice(i, i + 4).map(ex => measure(ex, replies, used, localUrl))));
    if (record) {
      const complete = results.length === examples.length;
      const retained = complete ? Object.fromEntries([...used].sort().map(key => [key, replies[key]])) : replies;
      const temporary = repliesFile + '.' + process.pid + '.tmp';
      writeFileSync(temporary, JSON.stringify(retained, null, 2) + '\n');
      renameSync(temporary, repliesFile);
    }
  }
  if (args[0] === '--json') {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  console.log(`${results.length} cases; smartapply invoked its model on ${results.filter(row => row.fallback).length}.\n`);
  const cohorts = [
    ['All cases', results],
    ['Archived edit attempts', results.filter(row => row.cohort === 'archive')],
    ['Controlled generateDiff trials', results.filter(row => row.cohort === 'controlled')],
  ];
  for (const [label, rows] of cohorts) {
    console.log(`\n${label} (${rows.length})`);
    printTable(rows);
  }
}

function printTable(results) {
  console.log('| Tool | Correct | Wrong | Refused |');
  console.log('| --- | ---: | ---: | ---: |');
  for (const [key, label] of Object.entries(tools)) {
    const counts = ['correct', 'wrong', 'refused'].map(state => results.filter(row => row[key] === state).length);
    console.log(`| ${label} | ${counts.join(' | ')} |`);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
