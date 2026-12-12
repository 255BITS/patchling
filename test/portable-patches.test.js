import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import test from 'node:test';
import { applyDiff, smartapply, SmartApplyError } from '../src/index.js';
import fixture from './fixtures/portable-patches.json' with { type: 'json' };
import prompts from '../src/parity/prompts.json' with { type: 'json' };

test('the model sees a working example from the portable patch suite', () => {
  const { diff } = fixture.cases.find(({ id }) => id === 'prompt-example');
  assert.ok(prompts.diffToolPrompt.includes(diff));
});

for (const { id, original, diff, expected, refused } of fixture.cases) {
  test(id, async () => {
    const before = structuredClone(original);
    const files = refused ? original : expected;
    assert.deepEqual(applyDiff(original, diff), { changed: !isDeepStrictEqual(before, files), files });
    const result = smartapply(diff, original, {
      callLlmForApply() { assert.fail('a local patch must not contact a model'); },
    });
    if (refused) await assert.rejects(result, SmartApplyError);
    else assert.deepEqual(await result, expected);
    assert.deepEqual(original, before);
  });
}
