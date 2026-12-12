import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callLlm, createMemoryCache, filterRelevant, generateDiff, setEnv, smartapply } from '../src/index.js';

const files = { 'one.py': "print('old')\n" };
const patch = '--- a/one.py\n+++ b/one.py\n@@ -1 +1 @@\n-print("old")\n+print("new")\n';

test('the built-in client never sends a prompt with a missing or cleared key', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  t.after(() => setEnv('PATCHLING_LLM_API_KEY', undefined));
  for (const apiKey of [undefined, '', '  ']) {
    if (apiKey !== undefined) setEnv('PATCHLING_LLM_API_KEY', 'a previous account');
    await assert.rejects(generateDiff('', 'change', { apiKey }), /PATCHLING_LLM_API_KEY/);
    await assert.rejects(smartapply(patch, files, { apiKey }), /PATCHLING_LLM_API_KEY/);
    await assert.rejects(filterRelevant(files, 'edit', { apiKey, cache: false }), /PATCHLING_LLM_API_KEY/);
    assert.deepEqual(await smartapply(patch.replace('"old"', "'old'"), files, { apiKey }),
      { 'one.py': 'print("new")\n' });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('custom transport without a key receives no synthetic authorization header', async () => {
  await callLlm({ model: 'local', messages: [], fetchImpl: async (_, options) => {
    assert.equal(Object.hasOwn(options.headers, 'Authorization'), false);
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  } });
});

test('direct Messages requests reuse the omitted-effort judgment and leave proxy paths alone', async t => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push([url, JSON.parse(init.body).reasoning_effort]);
    if (init.headers['x-api-key']) {
      return Response.json({ content: [{ type: 'text', text: 'yes' }], stop_reason: 'end_turn' });
    }
    return Response.json({ choices: [{ message: { content: 'yes' } }] });
  });
  const options = { apiKey: 'test', model: 'claude', cache: createMemoryCache(), baseUrl: 'https://API.ANTHROPIC.COM/v1' };
  await filterRelevant(files, 'edit', options);
  const again = await filterRelevant(files, 'edit', { ...options, reasoningEffort: null });
  assert.ok(again.decisions[0].cached);
  const proxy = 'https://compatible.test/api.anthropic.com/v1';
  await filterRelevant(files, 'edit', { ...options, cache: false, baseUrl: proxy });
  assert.deepEqual(sent, [
    ['https://api.anthropic.com/v1/messages', undefined],
    [proxy + '/chat/completions', 'low'],
  ]);
});
