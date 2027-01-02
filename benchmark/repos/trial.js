import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyAnchored, buildEnvironment, callLlmForApply, generateDiff, smartapply } from '../../src/index.js';
import { BudgetError, MissingReplyError } from './client.js';
import { SandboxError } from './sandbox.js';

/** The patch needs a model and this mode has none. */
class NeedsModel extends Error {}

/** Each mode gets the same diff and returns the new files or throws. */
export const modes = {
  anchored: async (diff, files) => applyAnchored(diff, files),
  'smartapply-offline': (diff, files, { model }) => smartapply(diff, files, {
    model, callLlmForApply: () => { throw new NeedsModel('The patch needs a model.'); },
  }),
  'smartapply-repair': (diff, files, { model, maxTokens, request }) => smartapply(diff, files, {
    model, maxTokens, concurrency: 1,
    callLlmForApply: (path, content, patch, name, options) => callLlmForApply(path, content, patch, name, { ...options, callLlm: request }),
  }),
};

const total = (calls, field) => calls.reduce((sum, call) => sum + (call[field] ?? 0), 0);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
// These end the run. Every other error is an outcome.
const fatal = error => error instanceof BudgetError || error instanceof SandboxError || [401, 402, 403, 429].includes(error?.status);

/** Ask once for a diff. All modes share it, so a difference between them comes from applying alone. */
export async function generate(task, source, { model, maxTokens, request }) {
  const calls = [];
  const generation = { calls, diff: '', outcome: null, reason: null };
  try {
    generation.diff = await generateDiff(buildEnvironment(source.visible), task.goal, {
      model, maxTokens, callLlm: options => request(options, { task, stage: 'generate', calls }),
    });
    if (!generation.diff.trim()) Object.assign(generation, { outcome: 'no_diff', reason: 'no diff in the reply' });
  } catch (error) {
    if (fatal(error)) throw error;
    Object.assign(generation, error.name === 'IncompleteCompletionError'
      ? { outcome: 'no_diff', reason: error.message }
      : { outcome: 'error', reason: error instanceof MissingReplyError ? 'no recorded reply' : error.message });
  }
  return generation;
}

/**
 * Apply `patch` with Git. Returns the files only if every hunk fits exactly at the lines it names.
 * With `miscounted` the line numbers can be off, as when a model counts a line that does not exist.
 */
function applyWithGit(patch, files, { miscounted = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'patchling-repos-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(root, dirname(path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const strip = /^(?:diff --git a\/|--- a\/|\+\+\+ b\/)/m.test(patch) ? '-p1' : '-p0';
    const result = spawnSync('git', ['apply', '--verbose', '--whitespace=nowarn', ...(miscounted ? ['--recount', '--unidiff-zero'] : []), strip, '-'], {
      cwd: root, input: patch, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: dirname(root) },
    });
    if (result.error) throw result.error;
    if (result.status !== 0 || (miscounted ? /with fuzz/ : /\(offset |with fuzz/).test(result.stderr)) return null;
    const after = {};
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      after[path.slice(root.length + 1)] = readFileSync(path, 'utf8');
    }
    return after;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const sameFiles = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(path => a[path] === b[path]);

/** Count lines without their outer whitespace. Blank lines do not count. */
function tally(lines, sign, counts = new Map()) {
  for (const line of lines) {
    const key = line.trim();
    if (key) counts.set(key, (counts.get(key) ?? 0) + sign);
  }
  return counts;
}

/** Net lines that a diff or envelope adds (+) and removes (-). Null if it has no hunks, as with edit blocks. */
function requestedLines(patch, before) {
  const counts = new Map();
  let inside = false, hunks = 0;
  const lines = patch.split('\n');
  for (const [index, line] of lines.entries()) {
    const [, action, path] = /^\*\*\* (Add|Update|Delete) File: (.*?)\s*$/.exec(line) ?? [];
    if (action === 'Delete') tally((before[path] ?? '').split('\n'), -1, counts);
    if (action || line.startsWith('@@')) { inside = true; hunks++; }
    else if (line.startsWith('diff --git ') || (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ '))) inside = false;
    else if (inside && /^[+-]/.test(line)) tally([line.slice(1)], line[0] === '+' ? 1 : -1, counts);
  }
  return hunks ? counts : null;
}

/**
 * Leave out removals of lines that no file has. The model counted them, so the old line numbers below shrink.
 * Returns null if there are none.
 */
function withoutMissingLines(patch, before) {
  const present = new Set(Object.values(before).flatMap(text => text.split('\n')));
  const lines = patch.split('\n'), kept = [];
  let inside = false, dropped = 0;
  for (const [index, line] of lines.entries()) {
    const isHunk = line.startsWith('@@ -');
    if (isHunk) inside = true;
    else if (line.startsWith('diff --git ') || (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ '))) {
      inside = false;
      dropped = 0;
    } else if (inside && line.startsWith('-') && !present.has(line.slice(1))) {
      dropped++;
      continue;
    }
    kept.push(isHunk ? line.replace(/\d+/, start => String(start - dropped)) : line);
  }
  return kept.length < lines.length ? kept.join('\n') : null;
}

/**
 * Did the tool that reported success make the edit that the diff describes?
 * - `git`: every hunk fits at the lines it names and the result equals Git's.
 * - `lines`: exactly the requested lines changed. Their place is not proven.
 * - `adapted`: as many lines changed as requested, but some differ, for example after a rename. Or the diff removes a
 *   line that no file has, and the result equals Git's without that line.
 * - `unchecked`: the reply has no hunks to compare with.
 * - `wrong`: the result differs from Git's, or edits were lost or made up.
 * With `verbatim` the tool never adapts a diff, so `adapted` is `wrong` too.
 */
export function checkEdit(patch, before, after, { verbatim = false } = {}) {
  const edit = compareEdit(patch, before, after, verbatim);
  // A reply can repeat a whole file section. Patchling skips the copy, but Git and the line counts do not.
  const sections = patch.split(/^(?=diff --git |--- .*\n\+\+\+ )/m);
  const once = [...new Map(sections.map(section => [section.trimEnd(), section])).values()].join('');
  return edit.check === 'wrong' && once !== patch ? compareEdit(once, before, after, verbatim) : edit;
}

function compareEdit(patch, before, after, verbatim) {
  const git = applyWithGit(patch, before);
  if (git) return sameFiles(git, after) ? { check: 'git' } : { check: 'wrong', detail: 'differs from git apply' };
  const wanted = requestedLines(patch, before);
  if (!wanted) return { check: 'unchecked' };
  const made = new Map();
  for (const text of Object.values(after)) tally(text.split('\n'), 1, made);
  for (const text of Object.values(before)) tally(text.split('\n'), -1, made);
  const present = tally(Object.values(before).flatMap(text => text.split('\n')), 1);
  const lost = { add: 0, remove: 0 }, extra = { add: 0, remove: 0 };
  const examples = [];
  for (const line of new Set([...wanted.keys(), ...made.keys()])) {
    const difference = (made.get(line) ?? 0) - (wanted.get(line) ?? 0);
    if (!difference) continue;
    // Patchling skips a hunk whose result is already there.
    if (difference < 0 && wanted.get(line) > 0 && present.has(line)) continue;
    examples.push(line.slice(0, 120));
    if (wanted.get(line) > 0 && difference < 0) lost.add -= difference;
    else if (wanted.get(line) < 0 && difference > 0) lost.remove += difference;
    else if (difference > 0) extra.add += difference;
    else extra.remove -= difference;
  }
  if (!examples.length) return { check: 'lines' };
  if (!verbatim && lost.add === extra.add && lost.remove === extra.remove) return { check: 'adapted' };
  const possible = verbatim ? null : withoutMissingLines(patch, before), edited = possible && applyWithGit(possible, before, { miscounted: true });
  if (edited && sameFiles(edited, after)) return { check: 'adapted' };
  return { check: 'wrong', detail: `lines differ from the diff: ${examples.slice(0, 3).join(' | ')}` };
}

/** A model can name a path that cannot be unpacked. That fails one trial and must not stop a paid run. */
function unusable(path, tree) {
  const parts = path.split('/');
  return Buffer.byteLength(path) > 155 || path.includes('\0') || parts.some(part => ['', '.', '..'].includes(part) || Buffer.byteLength(part) > 100)
    || parts.some((_, index) => index && tree.has(parts.slice(0, index).join('/'))) // A file where a folder is needed.
    || [...tree.keys()].some(other => other.startsWith(path + '/')); // A folder where the file should be.
}

/** Put the edited files into the project. The reference tests always win over what a model wrote. */
function project(task, source, files) {
  const tree = new Map(source.before);
  for (const path of task.visible) if (!Object.hasOwn(files, path)) tree.delete(path);
  for (const [path, content] of Object.entries(files)) {
    if (task.tests.includes(path)) continue;
    if (!task.visible.includes(path) && source.before.has(path)) return { unfit: `writes ${path}, which the model did not see` };
    if (unusable(path, tree)) return { unfit: `writes the unusable path ${path.slice(0, 200)}` };
    tree.set(path, { content: Buffer.from(content), executable: source.before.get(path)?.executable ?? false });
  }
  return { tree };
}

/** The tests pass only if the chosen ones ran and passed, nothing failed and no test disappeared. */
export function judge(result, proof) {
  if (result.stopped) return `tests stopped: ${result.stopped}`;
  const passed = new Set(result.passed);
  const missing = proof.failToPass.filter(name => !passed.has(name));
  if (result.failed.length) return `${result.failed.length} tests failed`;
  if (missing.length) return `${missing.length} chosen tests did not run`;
  if (result.exit !== 0) return `the test command ended with ${result.exit}`;
  if (result.passed.length < proof.passed) return `only ${result.passed.length} of ${proof.passed} tests passed`;
  return null;
}

/**
 * Apply one diff in every chosen mode and test each distinct result once.
 * @returns {Promise<object[]>} one journal row per mode
 */
export async function trials(task, source, generation, { model, maxTokens, request, chosen, proof, test }) {
  const tested = new Map();
  const rows = [];
  for (const mode of chosen) {
    const repairs = [];
    const row = { type: 'trial', task: task.id, model, mode, outcome: generation.outcome, reason: generation.reason };
    let files = null;
    const started = performance.now();
    if (!row.outcome) {
      try {
        files = await modes[mode](generation.diff, source.visible, {
          model, maxTokens, request: options => request(options, { task, stage: 'repair', calls: repairs }),
        });
      } catch (error) {
        if (fatal(error)) throw error;
        if (error instanceof NeedsModel) Object.assign(row, { outcome: 'refused', reason: 'needs a model' });
        else if (['PatchError', 'SmartApplyError'].includes(error.name)) Object.assign(row, { outcome: 'refused', reason: error.code ?? error.message });
        else if (error.name === 'IncompleteCompletionError') Object.assign(row, { outcome: 'refused', reason: 'incomplete repair reply' });
        else Object.assign(row, { outcome: 'error', reason: error instanceof MissingReplyError ? 'no recorded reply' : error.message });
      }
    }
    const elapsed = performance.now() - started;
    if (files) {
      const edit = checkEdit(generation.diff, source.visible, files, { verbatim: mode === 'anchored' });
      const result = digest(Object.entries(files).sort());
      const { tree, unfit } = project(task, source, files);
      if (tree && !tested.has(result)) tested.set(result, await test(task, tree));
      const run = tested.get(result);
      const problem = unfit ?? judge(run, proof);
      Object.assign(row, {
        outcome: edit.check === 'wrong' ? 'wrong_edit' : problem ? 'fail' : 'pass',
        reason: edit.check === 'wrong' ? edit.detail : problem,
        edit: edit.check, result, testsPass: !problem,
        ...(run && { tests: { passed: run.passed.length, failed: run.failed.slice(0, 20), ms: run.ms, ...(problem && { log: run.log.slice(-2000) }) } }),
      });
    }
    // The cost of this mode on its own. The modes share one generation request.
    const calls = [...generation.calls, ...repairs];
    Object.assign(row, {
      calls: calls.length, repairs: repairs.length, inputTokens: total(calls, 'input'), outputTokens: total(calls, 'output'),
      usd: calls.some(call => call.usd === null) ? null : total(calls, 'usd'),
      ms: { model: total(calls, 'ms'), apply: Math.max(0, Math.round(elapsed - total(repairs, 'ms'))) },
    });
    rows.push(row);
  }
  // Two different results from one diff cannot both be right.
  const results = new Set(rows.map(row => row.result).filter(Boolean));
  if (results.size > 1) for (const row of rows) if (row.result) row.disagrees = true;
  return rows;
}
