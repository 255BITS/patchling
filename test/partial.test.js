import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePatchGroups } from '../src/applydiff.js';
import { applyPartial } from '../src/index.js';
import fixture from './fixtures/partial-patches.json' with { type: 'json' };

const EMPTY = { method: null, line: null, declared: null, offset: null, places: [], names: [], code: null, reason: null };
const F = '--- a/f\n+++ b/f\n';
const GAME = 'let speed = 1;\nlet lives = 3;\n';

for (const { id, original, diff, accept, files, hunks, refusedPatch } of fixture.cases) {
  test(id, () => {
    const before = structuredClone(original);
    const result = applyPartial(diff, original, { accept });
    assert.deepEqual(original, before, 'the input stays as it is');
    assert.deepEqual(result.files, files);
    assert.deepEqual(result.hunks.map(({ message, ...hunk }) => {
      assert.equal(typeof message, hunk.status === 'refused' ? 'string' : 'object');
      return hunk;
    }), hunks.map(hunk => ({ path: null, ...EMPTY, ...hunk })));
    assert.equal(result.refusedPatch, refusedPatch);
  });
}

test('every @@ line has a report, and every refused hunk is in the refused patch', () => {
  for (const { id, original, diff, accept } of fixture.cases) {
    const { files, hunks, refusedPatch } = applyPartial(diff, original, { accept });
    const headers = text => text.split(/\r?\n/).filter(line => line.startsWith('@@')).length;
    assert.equal(headers(hunks.map(({ text }) => text).join('\n')), headers(diff), id);
    const refused = hunks.filter(({ status }) => status === 'refused');
    assert.equal(refusedPatch === '', refused.length === 0, id);
    if (hunks.some(({ reason }) => reason === 'outside_fence')) continue; // Without the fences it is an edit.
    // The patch is for the returned files, so what did not fit before does not fit now.
    const again = applyPartial(refusedPatch, files, { accept });
    assert.deepEqual(again.hunks.map(({ path, status }) => [path, status]).sort(), refused.map(({ path, status }) => [path, status]).sort(), id);
    assert.deepEqual(again.files, files, id);
  }
});

test('the refused patch keeps to its form and can be applied once the file allows it', () => {
  const diff = `${F}@@ -1,1 +1,2 @@\n let speed = 1;\n+let more = 1;\n@@ -2,2 +3,3 @@\n let lives = 3;\n let score = 0;\n+let time = 9;\n`;
  const { files, refusedPatch } = applyPartial(diff, { f: GAME });
  assert.equal(refusedPatch, `${F}@@ -3,2 +3,3 @@\n let lives = 3;\n let score = 0;\n+let time = 9;\n`);
  assert.equal(parsePatchGroups(refusedPatch).length, 1);
  const later = applyPartial(refusedPatch, { f: files.f + 'let score = 0;\n' });
  assert.equal(later.files.f, 'let speed = 1;\nlet more = 1;\nlet lives = 3;\nlet score = 0;\nlet time = 9;\n');
  assert.deepEqual([later.hunks[0].offset, later.refusedPatch], [0, '']);
});

test('accept takes public method names only', () => {
  for (const accept of ['exact', ['fuzzy'], [null], {}, null]) {
    assert.throws(() => applyPartial(F, { f: GAME }, { accept }), { name: 'TypeError', message: /whitespace, names, context, line_number/ });
  }
  assert.throws(() => applyPartial(null, {}), TypeError);
  assert.throws(() => applyPartial(F, null), TypeError);
  const diff = `${F}@@\n-let speed  = 1;\n+let speed = 9;\n`;
  assert.equal(applyPartial(diff, { f: GAME }, { accept: undefined }).hunks.length, 1);
});

test('reports do not share state with a later call', () => {
  const first = applyPartial(`${F}@@\n-let speed = 1;\n+let speed = 9;\n`, { f: GAME });
  first.hunks[0].places.push(7);
  first.files.f = '';
  assert.deepEqual(applyPartial(`${F}@@\n-let speed = 1;\n+let speed = 9;\n`, { f: GAME }).hunks[0].places, [1]);
});

test('many hunks for a large file with many copies stay fast', { timeout: 20000 }, () => {
  const rows = Array.from({ length: 20000 }, (_, i) => `  value = ${i % 7};`);
  const diff = F + Array.from({ length: 500 }, (_, k) => `@@ -${40 * k + 2},1 +${40 * k + 2},1 @@\n-${rows[40 * k + 1]}\n+  changed${k}();\n`).join('');
  const { hunks } = applyPartial(diff, { f: rows.join('\n') + '\n' });
  assert.ok(hunks.every(({ status, offset }, k) => status === 'applied' && offset === 0 && hunks[k].line === 40 * k + 2));
});

test('a refused patch keeps an edit that was cut off incomplete', () => {
  const edit = '@@\n-let speed = 1;\n';
  for (const diff of ['```diff\n' + F + edit, `*** Begin Patch\n*** Update File: f\n${edit}`, `${F}@@ -1,1 +1,1 @@\n-let speed = 1;\n`]) {
    let patch = diff;
    for (let round = 0; round < 3; round++) {
      const { files, hunks, refusedPatch } = applyPartial(patch, { f: GAME });
      assert.deepEqual([files.f, hunks.map(({ reason }) => reason)], [GAME, ['cut_off']]);
      patch = refusedPatch;
    }
  }
});
