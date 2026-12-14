import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryCache, filterRelevant, planSourceFilter, selectSources } from '../src/index.js';

const fixture = new URL('./fixtures/source-plan.json', import.meta.url);
const scored = { api: 'decisions', apiKey: 'mock', cache: false, concurrency: 1 };
const response = probability => ({
  answers: [{ type: 'predicate', name: 'relevant', probability }],
  usage: { input_tokens: 31 },
});

for (const item of JSON.parse(readFileSync(fixture, 'utf8'))) {
  test(`planSourceFilter can ${item.name}`, async () => {
    const original = structuredClone(item);
    const { files, keep, budgetBytes, score, skip, requiredBytes } = item;
    const opts = { keep, budgetBytes };
    const plan = planSourceFilter(files, opts);
    assert.deepEqual(plan, { keepPaths: [...new Set(keep)], budgetExclusions: skip, requiredBytes });
    const sent = [], seen = [];
    const result = await filterRelevant(files, 'find a file', {
      ...scored, ...plan, maxBytes: 1, onDecision: d => seen.push(d.path),
      callLlm: async req => {
        sent.push(req.input[0].content[0].data.path);
        return response(0.9);
      },
    });
    assert.deepEqual(sent, score);
    assert.deepEqual(seen.sort(), Object.keys(files).sort());
    assert.deepEqual(result.decisions.map(d => d.path), Object.keys(files));
    assert.equal(result.billedTokens, 31 * score.length);
    assert.equal(result.failedOpen, 0);
    for (const d of result.decisions.filter(d => !score.includes(d.path))) {
      assert.equal(d.skippedReason, keep.includes(d.path) ? 'kept' : 'budget');
      assert.equal(d.tokens, 0);
      assert.equal(d.cached, false);
      assert.equal(d.decision, keep.includes(d.path) ? 'yes' : 'no');
    }
    const all = Object.keys(files).map(path => ({ path, decision: 'yes', probability: 0.9 }));
    assert.deepEqual(selectSources(files, result.decisions, opts), selectSources(files, all, opts));
    assert.deepEqual(item, original);
  });
}

test('local choices avoid requests without replacing a cached no or yes', async () => {
  const files = { a: 'A', b: 'B', c: 'C' };
  let calls = 0;
  const opts = { ...scored, cache: createMemoryCache(), callLlm: async req => {
    calls++;
    return response(req.input[0].content[0].data.path === 'a' ? 0 : 1);
  } };
  assert.deepEqual((await filterRelevant(files, 'goal', opts)).files, { b: 'B', c: 'C' });
  const local = await filterRelevant(files, 'goal', { ...opts, keepPaths: ['a'], budgetExclusions: ['b'] });
  assert.deepEqual(local.files, { a: 'A', c: 'C' });
  assert.deepEqual(local.decisions.map(d => d.cached), [false, false, true]);
  const again = await filterRelevant(files, 'goal', opts);
  assert.deepEqual(again.files, { b: 'B', c: 'C' });
  assert.ok(again.decisions.every(d => d.cached));
  assert.equal(calls, 3);
});

test('invalid paths, exclusions and conflicting rules fail before any model call', async () => {
  const files = { a: 'A', b: 'BB', c: '\0', 'package-lock.json': '{}' };
  let calls = 0;
  const run = opts => filterRelevant(files, 'goal', {
    ...scored, ...opts, callLlm: async () => { calls++; return response(1); },
  });
  for (const arg of ['a', [null], ['constructor'], ['missing']]) {
    await assert.rejects(run({ keepPaths: arg }), /keepPaths/);
    await assert.rejects(run({ budgetExclusions: arg }), /budgetExclusions/);
  }
  await assert.rejects(run({ keepPaths: ['a'], budgetExclusions: ['a'] }), /disjoint/);
  await assert.rejects(run({ keepPaths: ['c'] }), /binary exclusion/);
  await assert.rejects(run({ keepPaths: ['package-lock.json'] }), /ignored exclusion/);
  await assert.rejects(run({ keepPaths: ['b'], maxBytes: 1, onOversize: 'exclude' }), /oversize exclusion/);
  assert.equal(calls, 0);
  assert.throws(() => planSourceFilter(files, { keep: ['b'], budgetBytes: 19 }), /need 20 bytes/);
  assert.throws(() => planSourceFilter(files, { keep: ['missing'], budgetBytes: 1 }), /outside/);
  assert.throws(() => planSourceFilter(files, { budgetBytes: Infinity }), /positive safe integer/);
});

test('chat keeps local policy precedence and uncertain answers still require space', async () => {
  const files = { a: 'A', b: 'B', c: 'C', d: 'DD' };
  const opts = { keep: ['a'], budgetBytes: 38 };
  const plan = planSourceFilter(files, opts);
  const result = await filterRelevant(files, 'goal', {
    ...plan, apiKey: 'mock', cache: false, maxBytes: 1, onOversize: 'include',
    callLlm: async () => ({ choices: [{ message: { content: 'maybe' } }] }),
  });
  assert.deepEqual(result.decisions.map(d => d.skippedReason), ['kept', null, null, 'oversize']);
  assert.equal(result.failedOpen, 2);
  assert.throws(() => selectSources(files, result.decisions, opts), /need 77 bytes/);
});
