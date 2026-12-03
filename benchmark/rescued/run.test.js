import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { score, nativeTool } from './run.js';

const original = { 'note.txt': 'one\ntwo\nthree\n' };
const expected = { 'note.txt': 'one\nTWO\nthree\n' };
const headers = '--- a/note.txt\n+++ b/note.txt\n';
const good = { original, expected, patch: headers + '@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n' };

test('a returned no-op, changed EOF and extra file are wrong; a declined no-op is refused', () => {
  assert.equal(score(original, expected, original, false), 'wrong');
  assert.equal(score(original, expected, original, true), 'refused');
  assert.equal(score(original, expected, { 'note.txt': 'one\nTWO\nthree' }, false), 'wrong');
  assert.equal(score(original, expected, { ...expected, extra: '' }, false), 'wrong');
});

test('Git handles an ordinary diff under either standard path convention', () => {
  assert.equal(nativeTool('git', good), 'correct');
  const plain = good.patch.replace('--- a/', '--- ').replace('+++ b/', '+++ ');
  assert.equal(nativeTool('git', { ...good, patch: plain }), 'correct');
});

const hasGnuPatch = spawnSync('patch', ['--version'], { encoding: 'utf8' }).stdout?.startsWith('GNU patch ');
test('a partially written GNU patch is wrong even when it exits nonzero', { skip: !hasGnuPatch }, () => {
  assert.equal(nativeTool('patch', good), 'correct');
  const partial = good.patch + '@@ -7,3 +7,3 @@\n nowhere\n-nope\n+NOPE\n missing\n';
  assert.equal(nativeTool('patch', { ...good, patch: partial }), 'wrong');
  assert.equal(nativeTool('git', { ...good, patch: partial }), 'refused');
});

test('invalid fixture paths stop before native application', () => {
  assert.throws(() => nativeTool('git', { ...good, original: { '../outside': 'x' } }), /Unsafe fixture path/);
  assert.throws(() => nativeTool('patch', { ...good, patch: headers.replace('a/note', 'a/../note') }), /Unsafe fixture path/);
});
