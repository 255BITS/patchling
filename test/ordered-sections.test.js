import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDiff, applyPatchToFile, parseDiffPerFile, smartapply, smartapplyDetailed } from '../src/index.js';
import { isDeletionPatch } from '../src/applydiff.js';

const edit = (path, before, after) => `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${before}\n+${after}\n`;
const remove = '--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n';
const create = '--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+restored\n';
const change = edit('f', 'a', 'b'), other = edit('g', 'one', 'two');
const offline = { callLlmForApply: async () => { throw new Error('unresolved'); } };

test('same-path sections use each preceding result and keep one outcome per path', async () => {
  const diff = change + other + edit('f', 'b', 'c');
  const before = { f: 'a\n', g: 'one\n' }, expected = { f: 'c\n', g: 'two\n' };
  assert.deepEqual(applyDiff(before, diff), { changed: true, files: expected });
  assert.deepEqual(await smartapply(diff, before, offline), expected);
  const result = await smartapplyDetailed(diff, before, offline);
  assert.deepEqual(result.results.map(r => [r.path, r.status]), [['f', 'clean'], ['g', 'clean']]);
  assert.equal(applyPatchToFile(before.f, parseDiffPerFile(diff)[0][1]), expected.f);
});

test('deletion followed by creation keeps the recreated path', async () => {
  const diff = remove + create, before = { f: 'a\n' }, expected = { f: 'restored\n' };
  assert.deepEqual(applyDiff(before, diff).files, expected);
  assert.deepEqual(await smartapply(diff, before, offline), expected);
  assert.equal(isDeletionPatch(parseDiffPerFile(diff)[0][1]), false);
});

test('failed later sections roll back this path and preserve unrelated detailed results', async () => {
  const diff = remove + create + other + edit('f', 'missing', 'bad');
  const before = { f: 'a\n', g: 'one\n' };
  assert.deepEqual(applyDiff(before, diff), { changed: false, files: before });
  const result = await smartapplyDetailed(diff, before, offline);
  assert.deepEqual(result.files, { f: 'a\n', g: 'two\n' });
  assert.deepEqual(result.results.map(r => r.status), ['failed', 'clean']);
  await assert.rejects(smartapply(diff, before, offline), /unresolved/);
});

test('forced repairs see prior section output in order', async () => {
  const seen = [], values = ['b\n', 'c\n'];
  const result = await smartapplyDetailed(change + edit('f','b','c'), {f:'a\n'}, {
    forceLlm: true, callLlmForApply: async (_path, original) => { seen.push(original); return values.shift(); },
  });
  assert.deepEqual(seen.map(s => s.trimEnd()), ['a','b']);
  assert.equal(result.results[0].status, 'llm');
  assert.equal(result.files.f.trimEnd(), 'c');
});

test('repeated Update File sections retain boundaries through the parser API', () => {
  const diff = '*** Begin Patch\n*** Update File: f\n@@\n-a\n+b\n*** Update File: f\n@@\n-b\n+c\n*** End Patch';
  assert.deepEqual(applyDiff({f:'a\n'}, diff).files, {f:'c\n'});
  assert.equal(applyPatchToFile('a\n', parseDiffPerFile(diff)[0][1]), 'c\n');
});
