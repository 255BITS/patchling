import assert from 'node:assert/strict';
import test from 'node:test';
import { diffOutputViolatesIntent } from '../src/applydiff.js';
import { SmartApplyError, smartapply } from '../src/index.js';
import fixture from './fixtures/repair-checks.json' with { type: 'json' };

for (const { id, original, diff, reply, accepted } of fixture.cases) {
  test(id, async () => {
    assert.equal(diffOutputViolatesIntent(original, reply, diff), !accepted);
    const files = { f: original };
    await assert.rejects(smartapply(diff, files, { localOnly: true }), SmartApplyError, 'no local step may guess');
    let calls = 0;
    const repaired = smartapply(diff, files, { callLlmForApply: () => { calls++; return reply; } });
    if (accepted) assert.deepEqual(await repaired, { f: reply });
    else await assert.rejects(repaired, SmartApplyError);
    assert.ok(calls || !accepted);
    assert.deepEqual(files, { f: original }, 'the input stays as it is');
  });
}
