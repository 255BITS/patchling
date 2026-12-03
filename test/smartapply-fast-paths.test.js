import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { smartapply } from '../src/index.js';

const fixture = new URL('./fixtures/parity/smartapply-fast-paths.json', import.meta.url);
const { cases } = JSON.parse(readFileSync(fixture, 'utf8'));

for (const { id, original, diff, expected } of cases) {
  test(id, async () => {
    const fallback = new Error('model requested');
    const files = { 'f.txt': original };
    const apply = smartapply(diff, files, { callLlmForApply: async () => { throw fallback; } });
    if (expected === null) {
      await assert.rejects(apply, (err) => err === fallback);
    } else {
      assert.deepEqual(await apply, { 'f.txt': expected });
    }
    assert.equal(files['f.txt'], original);
  });
}
