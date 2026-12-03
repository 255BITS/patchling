import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDiff, smartapplyDetailed } from '../src/index.js';

import fixture from './fixtures/parity/patch-transitions.json' with { type: 'json' };

for (const { id, diff, original, expected } of fixture.cases) {
  test(id, async () => {
    assert.deepEqual(applyDiff(original, diff), { changed: true, files: expected });
    const result = await smartapplyDetailed(diff, original, {
      callLlmForApply: () => { throw new Error('expected a local edit'); },
    });
    assert.deepEqual(result.files, expected);
    assert.ok(result.results.every(file => file.status === (Object.prototype.hasOwnProperty.call(expected, file.path) ? 'clean' : 'deleted')));
  });
}

test('deletion reports a change only once', () => {
  const diff = '--- a/empty\n+++ /dev/null\n';
  assert.deepEqual(applyDiff({ empty: '' }, diff), { changed: true, files: {} });
  assert.deepEqual(applyDiff({}, diff), { changed: false, files: {} });
});
