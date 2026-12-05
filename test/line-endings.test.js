import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDiff, smartapplyDetailed } from '../src/index.js';
import cases from './fixtures/line-endings.json' with { type: 'json' };

for (const { id, original, diff, expected, status = 'clean' } of cases) {
  test(id, async () => {
    const clean = status === 'clean';
    assert.deepEqual(applyDiff({ f: original }, diff), { changed: clean, files: { f: clean ? expected : original } });
    const result = await smartapplyDetailed(diff, { f: original }, { callLlmForApply: () => assert.fail('unexpected repair') });
    assert.deepEqual(result.files, { f: expected });
    assert.equal(result.results[0].status, status);
  });
}
