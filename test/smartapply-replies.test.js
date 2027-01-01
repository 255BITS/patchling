import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { smartapply } from '../src/index.js';

const fixture = new URL('./fixtures/parity/smartapply-replies.json', import.meta.url);
const { cases } = JSON.parse(readFileSync(fixture, 'utf8'));

/** The part of a reply that belongs to an excerpt of the original. */
function part(original, reply, excerpt) {
  const start = original.indexOf(excerpt), below = original.length - start - excerpt.length;
  return reply.slice(start, reply.length - below);
}

for (const { id, original, diff, accepts, rejects } of cases) {
  const apply = reply => {
    let requests = 0;
    const callLlmForApply = async (path, source) => { requests++; return part(original, reply, source); };
    return smartapply(diff, { 'f.txt': original }, { callLlmForApply }).finally(() => assert.equal(requests, 1));
  };
  test(id, async () => {
    for (const reply of accepts) assert.deepEqual(await apply(reply), { 'f.txt': reply });
    for (const reply of rejects) await assert.rejects(apply(reply), { name: 'SmartApplyError' }, reply);
  });
}
