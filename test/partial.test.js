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
    const headers = text => text.split(/\r\n?|\n/).filter(line => line.startsWith('@@')).length;
    assert.equal(headers(hunks.map(({ text }) => text).join('\n')), headers(diff), id);
    const refused = hunks.filter(({ status }) => status === 'refused');
    assert.equal(refusedPatch === '', refused.length === 0, id);
    // Every hunk still names its file. One without a name belongs to the only file.
    const again = applyPartial(refusedPatch, files, { accept });
    const names = Object.keys(files), only = names.length === 1 ? names[0] : null;
    const paths = list => list.map(({ path, reason }) => path ?? (reason === 'no_file_header' ? null : only)).sort();
    const other = refused.filter(({ reason }) => ['outside_fence', 'maybe_already_there'].includes(reason));
    assert.deepEqual(paths(again.hunks), paths(refused), id);
    // The patch is for the returned files, so what did not fit before does not fit now. Only an edit that was
    // refused because of its surroundings in the reply can.
    const applied = again.hunks.filter(({ status }) => status !== 'refused');
    assert.ok(applied.every(({ path }) => paths(other).includes(path)), id);
    if (!other.length) assert.deepEqual(again.files, files, id);
  }
});

const ways = file => [
  [`--- a/${file}`, `+++ b/${file}`], [`diff --git a/${file} b/${file}`, 'index 11..22 100644', `--- a/${file}`, `+++ b/${file}`],
  [`--- a/${file}`], [`+++ b/${file}`], [`Index: ${file}`], [`*** Update File: ${file}`], [`**${file}**`], [`### \`${file}\``], [`In ${file}:`],
];

test('every edit has a report and changes only the file that the reply names', () => {
  let seed = 7;
  const pick = list => list[Math.floor((seed = seed * 48271 % 2147483647) / 2147483647 * list.length)];
  const rows = Array.from({ length: 8 }, (_, i) => `let v${i} = ${i};`), text = rows.join('\n') + '\n';
  const count = { applied: 0, already_there: 0, refused: 0 };
  for (let round = 0; round < 1500; round++) {
    const files = pick([{ 'f.js': text }, { 'f.js': text, 'g.js': text }]);
    const edits = [], reply = [];
    for (let part = pick([1, 2, 3]); part > 0; part--) {
      const file = pick(['f.js', 'g.js', 'other.js']), name = pick(ways(file)), fence = pick(['```diff', '```diff', '```patch', '```', null]);
      const body = [];
      for (let k = pick([1, 2]); k > 0; k--) {
        const i = pick([0, 1, 2, 3, 4, 5, 6, 7]), added = `let new${edits.length} = 0;`;
        body.push(...pick([['@@'], [`@@ -${i + 1},1 +${i + 1},1 @@`], [`@@ -${i + 1} +${i + 1}`], []]), '-' + rows[i], '+' + added);
        edits.push([file, added]);
      }
      const block = pick([true, false, false, false]) ? body.filter(row => !row.startsWith('@@'))
        .flatMap(row => row[0] === '-' ? ['<<<<<<< SEARCH', row.slice(1), '======='] : [row.slice(1), '>>>>>>> REPLACE']) : body;
      const open = fence ? [fence] : [], above = pick([['Here is the change.', ''], ['- a note'], ['']]);
      reply.push(...above, ...pick([[...name, ...open], [...open, ...name]]), ...block, ...fence ? ['```'] : []);
    }
    const diff = reply.join(pick(['\n', '\r\n'])) + '\n';
    const { files: after, hunks, refusedPatch } = applyPartial(diff, files), again = applyPartial(refusedPatch, after);
    for (const [file, added] of edits) {
      const reports = hunks.filter(hunk => hunk.text.includes(added));
      assert.equal(reports.length, 1, diff);
      const [{ path, status }] = reports, elsewhere = [after, again.files].flatMap(Object.entries).filter(([name]) => name !== file);
      assert.ok(elsewhere.every(([, content]) => !content.includes(added)), diff);
      assert.ok(path === file || (path === null && status === 'refused'), diff);
      assert.equal(refusedPatch.includes(added), status === 'refused', diff);
      count[status]++;
    }
    // Nothing of the reply's framing gets into a file.
    for (const content of Object.values(after)) assert.match(content, /^(?:let (?:v|new)\d+ = \d;\n)+$/, diff);
  }
  assert.ok(count.applied > 200 && count.refused > 200);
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

test('many SEARCH blocks for a large file stay fast', { timeout: 20000 }, () => {
  const rows = Array.from({ length: 20000 }, (_, i) => `  const value${i} = compute(${i});`);
  const block = (k, row) => `f\n<<<<<<< SEARCH\n${row}\n=======\n${row}\n  added(${k});\n>>>>>>> REPLACE\n`;
  const diff = Array.from({ length: 400 }, (_, k) => block(k, k % 2 ? `  gone${k}();` : rows[40 * k])).join('\n');
  const { hunks, files } = applyPartial(diff, { f: rows.join('\n') + '\n' });
  assert.ok(hunks.every(({ status, line }, k) => k % 2 ? status === 'refused' : status === 'applied' && line === 40 * k + k / 2 + 1));
  assert.equal(files.f.split('\n').length, rows.length + 201);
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
