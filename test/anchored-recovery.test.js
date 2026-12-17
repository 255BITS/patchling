import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyAnchored, planAnchored, smartapply, smartapplyDetailed } from '../src/index.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/anchored-recovery.json', import.meta.url), 'utf8'));
for (const { id, original, diff, expected, refused } of cases) {
  test('anchored replay / ' + id, () => {
    const files = Object.freeze({ ...original });
    if (refused) assert.throws(() => applyAnchored(diff, files), SyntaxError);
    else {
      assert.deepEqual(applyAnchored(diff, files), expected);
      const plan = planAnchored(diff, files);
      assert.deepEqual(plan.files, expected);
      assert.deepEqual(plan.pending, []);
      assert.deepEqual(plan.staged, {});
    }
    assert.deepEqual(files, original);
  });
}

for (const { id, original, diff, preview } of cases.filter(c => c.preview)) {
  test('anchored preview / ' + id, () => {
    const files = Object.freeze({ ...original });
    const plan = planAnchored(diff, files);
    assert.deepEqual(plan.files, preview.files);
    assert.deepEqual(plan.staged, preview.staged);
    assert.deepEqual(plan.pending, preview.pending);
    assert.equal(plan.hunks.length, preview.hunks.length);
    for (const [index, fields] of preview.hunks.entries()) {
      for (const [key, value] of Object.entries(fields)) assert.deepEqual(plan.hunks[index][key], value);
    }
    assert.deepEqual(files, original);
  });
}

for (const name of ['comment and recount', 'complete postimage', 'insertion replay', 'old and satisfied']) {
  test('smart apply opts in without spending / ' + name, async () => {
    const { original, diff, expected } = cases.find(c => c.id === name);
    const files = Object.freeze({ ...original });
    let calls = 0;
    const opts = {
      anchoredContext: true,
      async callLlmForApply() {
        calls++;
        assert.fail('recoverable edit tried a model');
      },
    };
    assert.deepEqual(await smartapply(diff, files, opts), expected);
    const detailed = await smartapplyDetailed(diff, files, opts);
    assert.deepEqual(detailed.files, expected);
    assert.ok(['clean', 'adapted'].includes(detailed.results[0].status));
    assert.equal(calls, 0);
  });
}

for (const name of ['duplicate anchors', 'competing contiguous span', 'competing preimage and postimage',
  'ambiguous postimage', 'overlapping matches', 'invalid operation', 'zero line number',
  'single edit directive', 'single edit statement', 'single edit literal', 'trailing file header',
  'skipped return before longer suffix']) {
  test('unsafe smart match stops before repair / ' + name, async () => {
    const { original, diff } = cases.find(c => c.id === name);
    let calls = 0;
    const detailed = await smartapplyDetailed(diff, original, {
      anchoredContext: true,
      async callLlmForApply() { calls++; throw new Error('unexpected request'); },
    });
    assert.equal(calls, 0);
    assert.deepEqual(detailed.files, original);
    assert.equal(detailed.results[0].status, 'failed');
  });
}
