import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { applyDiff, applyPatchToFile, parseDiffPerFile, smartapply, smartapplyDetailed, SmartApplyError } from '../src/index.js';

const fixture = new URL('./fixtures/parity/edit-blocks.json', import.meta.url);
const { cases } = JSON.parse(readFileSync(fixture, 'utf8'));
const offline = { callLlmForApply: () => assert.fail('unexpected model call') };

for (const { id, original, diff, paths, expected, refused } of cases) {
  test(`edit blocks: ${id}`, async () => {
    const snapshot = structuredClone(original);
    const patches = parseDiffPerFile(diff);
    assert.deepEqual(patches.map(([path]) => path), paths);
    for (const [path, patch] of patches) {
      const before = Object.hasOwn(original, path) ? original[path] : '';
      assert.equal(applyPatchToFile(before, patch), refused ? null : expected[path]);
    }
    const applied = applyDiff(original, diff);
    if (refused) {
      assert.deepEqual(applied, { changed: false, files: original });
      await assert.rejects(smartapply(diff, original, offline), SmartApplyError);
    } else {
      assert.deepEqual(applied.files, expected);
      assert.equal(applied.changed, paths.length > 0);
      assert.deepEqual(await smartapply(diff, original, offline), expected);
    }
    assert.deepEqual(original, snapshot);
  });
}

test('single-file applier accepts an unlabelled SEARCH block', () => {
  assert.equal(applyPatchToFile('old', '<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE'), 'new');
});

test('forceLlm verifies the model result against the edit block', async () => {
  const diff = 'x\n```text\nnew\n```';
  let calls = 0;
  const callLlmForApply = () => { calls++; return 'new'; };
  assert.deepEqual(await smartapply(diff, { x: 'old' }, { forceLlm: true, callLlmForApply }), { x: 'new\n' });
  assert.equal(calls, 1);
  await assert.rejects(smartapply(diff, {}, { forceLlm: true, callLlmForApply: () => 'wrong' }), SmartApplyError);
});

test('detailed outcomes distinguish a literal whole file from a failed SEARCH', async () => {
  const diff = 'a\n```text\n+++ /dev/null\n```\nb\n<<<<<<< SEARCH\nmissing\n=======\nnew\n>>>>>>> REPLACE';
  const output = await smartapplyDetailed(diff, { b: 'old' }, offline);
  assert.deepEqual(output.files, { a: '+++ /dev/null\n', b: 'old' });
  assert.deepEqual(output.results.map(({ status }) => status), ['clean', 'failed']);
});
