import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEnvironment, countTokens } from '../src/index.js';

const files = { '😀': '🐈🐈🐈🐈', b: 'z' };
const expected = 'File: 😀\nContent:\n🐈🐈🐈🐈\nFile: b\nContent:\nz';
const estimate = countTokens(expected);

test('budget warnings report the serialized estimate and keep the full string', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const estimates = [];
  const opts = { tokenBudget: estimate - 1, onTokenEstimate: n => estimates.push(n) };
  assert.equal(buildEnvironment(files, opts), expected);
  assert.deepEqual(estimates, [estimate]);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], new RegExp(`${estimate} tokens.*budget of ${estimate - 1}.*filterRelevant`));
});

test('strict mode reports before throwing and accepts an exact fit after filtering', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const estimates = [];
  const filtered = 'File: 😀\nContent:\n🐈🐈🐈🐈';
  const opts = {
    tokenBudget: countTokens(filtered), onOverBudget: 'error', onTokenEstimate: n => estimates.push(n),
  };
  assert.throws(() => buildEnvironment(files, opts), { name: 'RangeError', message: /filterRelevant/ });
  const decisions = [{ path: '😀', decision: 'yes' }, { path: 'b', decision: 'no' }];
  assert.equal(buildEnvironment(files, { ...opts, decisions }), filtered);
  assert.deepEqual(estimates, [estimate, countTokens(filtered)]);
  assert.equal(warn.mock.callCount(), 0);
});

test('the default limit warns and disabling it still permits estimates', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const large = { large: 'a'.repeat(128_000 * 4) };
  const env = buildEnvironment(large);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /budget of 128000/);
  const estimates = [];
  const opts = { tokenBudget: null, onTokenEstimate: n => estimates.push(n) };
  assert.equal(buildEnvironment(large, opts), env);
  assert.equal(buildEnvironment({}, { ...opts, tokenBudget: 0 }), '');
  assert.deepEqual(estimates, [countTokens(env), 0]);
  assert.equal(warn.mock.callCount(), 1);
});

test('invalid budget options fail early', () => {
  for (const tokenBudget of [-1, 1.5, false, Infinity]) {
    assert.throws(() => buildEnvironment(files, { tokenBudget }), /tokenBudget/);
  }
  assert.throws(() => buildEnvironment(files, { onOverBudget: 'truncate' }), /onOverBudget/);
  assert.throws(() => buildEnvironment(files, { onTokenEstimate: 3 }), /onTokenEstimate/);
});
