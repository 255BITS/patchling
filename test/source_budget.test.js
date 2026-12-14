import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildEnvironment, filterRelevant, selectSources } from '../src/index.js';

const fixture = new URL('./fixtures/source-budget.json', import.meta.url);
for (const item of JSON.parse(readFileSync(fixture, 'utf8'))) {
  test(`source budget can ${item.name}`, () => {
    const original = structuredClone(item);
    const { files, decisions, keep, budgetBytes, selected, sourceBytes } = item;
    const result = selectSources(files, decisions, { budgetBytes, keep });
    assert.deepEqual(Object.keys(result.files), selected);
    assert.deepEqual(result.files, Object.fromEntries(selected.map(k => [k, files[k]])));
    assert.equal(result.sourceBytes, sourceBytes);
    assert.equal(Buffer.byteLength(buildEnvironment(result.files)) + Number(selected.length > 0), sourceBytes);
    assert.deepEqual(item, original);
  });
}

test('filter results can be fitted again offline without repeating a model request', async () => {
  const files = { a: 'A', b: 'B', c: 'C' };
  let requests = 0;
  const { decisions } = await filterRelevant(files, 'edit b', {
    api: 'decisions', apiKey: 'mock', cache: false, callLlm: async req => {
      requests++;
      const probability = req.input[0].content[0].data.path === 'b' ? 0.95 : 0.35;
      return { answers: [{ type: 'predicate', name: 'relevant', probability }] };
    },
  });
  assert.deepEqual(selectSources(files, decisions, { budgetBytes: 19 }).files, { b: 'B' });
  assert.deepEqual(selectSources(files, decisions, { budgetBytes: 38, keep: ['c'] }).files, { b: 'B', c: 'C' });
  assert.equal(requests, 3);
});

test('invalid input, an excluded pin and a budget that loses all context are errors', () => {
  const yes = { path: 'a', decision: 'yes' };
  const run = (decisions, budgetBytes = 19, keep = []) => selectSources({ a: 'A' }, decisions, { budgetBytes, keep });
  for (const budget of [0, -1, 0.9, NaN, Infinity, 2 ** 53]) {
    assert.throws(() => run([yes], budget), /positive safe integer/);
  }
  for (const probability of [-0.1, 2, NaN, '0.3', Infinity]) {
    assert.throws(() => run([{ ...yes, probability }]), /probability/);
  }
  assert.throws(() => run([], 19, ['b']), /outside/);
  assert.throws(() => run([]), /Missing/);
  assert.throws(() => run([yes, yes]), /duplicate/);
  assert.throws(() => run([{ ...yes, path: 'b' }]), /Unknown/);
  assert.throws(() => run([{ ...yes, decision: 'maybe' }]), /yes or no/);
  assert.throws(() => run([{ ...yes, decision: 'no', skippedReason: 'ignored' }], 19, ['a']), /excluded/);
  assert.throws(() => run([yes], 18), /No relevant file fits/);
  assert.throws(() => run([], 18, ['a']), /need 19 bytes/);
  assert.throws(() => run([{ ...yes, error: 'no answer' }], 18), /need 19 bytes/);
  assert.throws(() => selectSources({ a: new Uint8Array() }, [yes], { budgetBytes: 19 }), /text files/);
});
