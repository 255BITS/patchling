/** localOnly never asks a model, whatever client or key is there. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SmartApplyError, setEnv, smartapply, smartapplyDetailed, transform } from '../src/index.js';

const files = { 'a.py': 'one = 1\ntwo = 2\n', 'b.py': 'x = 1\ny = 0\nx = 1\n' };
const edit = (path, old, now) => `--- a/${path}\n+++ b/${path}\n@@ -9,1 +9,1 @@\n-${old}\n+${now}\n`;
const fits = edit('a.py', 'one = 1', 'one = 9');
const stale = edit('a.py', 'three = 3', 'three = 9'), twice = edit('b.py', 'x = 1', 'x = 9');

test('localOnly refuses what needs a model and makes no request', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('a request'));
  setEnv('PATCHLING_LLM_API_KEY', 'a configured key');
  t.after(() => setEnv('PATCHLING_LLM_API_KEY', undefined));
  for (const client of [{}, { apiKey: 'key', callLlmForApply: () => assert.fail('a request') }]) {
    const options = { ...client, localOnly: true };
    assert.deepEqual(await smartapply(fits, files, options), { ...files, 'a.py': 'one = 9\ntwo = 2\n' });
    for (const anchoredContext of [false, true]) {
      await assert.rejects(smartapply(stale, files, { ...options, anchoredContext }), error => error instanceof SmartApplyError
        && error.code === 'no_match' && error.path === 'a.py' && /hunk 1 in "a\.py" without a model/.test(error.message));
      await assert.rejects(smartapply(twice, files, { ...options, anchoredContext }), { code: 'ambiguous', path: 'b.py' });
    }
    const { files: after, results } = await smartapplyDetailed(fits + twice, files, options);
    assert.deepEqual(after, { ...files, 'a.py': 'one = 9\ntwo = 2\n' });
    assert.deepEqual(results.map(({ path, status, code }) => [path, status, code]), [['a.py', 'clean', undefined], ['b.py', 'failed', 'ambiguous']]);
  }
});

test('localOnly does not edit a place that the label after @@ rules out', async () => {
  const source = { f: 'one\nx = 1\nclass A:\ny = 2\n' };
  await assert.rejects(smartapply('--- a/f\n+++ b/f\n@@ class A:\n-x = 1\n+x = 9\n', source, { localOnly: true }), { code: 'no_match', path: 'f' });
});

test('localOnly and forceLlm exclude each other', async () => {
  await assert.rejects(smartapply(fits, files, { localOnly: true, forceLlm: true }), TypeError);
});

test('transform can generate with a model and apply without one', async () => {
  const replies = [stale, fits];
  const result = await transform(files, 'edit', {
    verify: after => after['a.py'].startsWith('one = 9'),
    generate: { callLlm: async () => ({ choices: [{ message: { content: '```diff\n' + replies.shift() + '```' } }] }) },
    apply: { localOnly: true, callLlmForApply: () => assert.fail('a request') },
  });
  assert.ok(result.verified);
  assert.match(result.log[0].error, /without a model/);
});
