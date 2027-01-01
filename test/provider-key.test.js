import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callLlm, callLlmForApply, createMemoryCache, filterRelevant, generateDiff, setEnv, smartapply } from '../src/index.js';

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

test('a client of the caller gets a key only if the caller passes one', async t => {
  setEnv('PATCHLING_LLM_API_KEY', 'from the environment');
  t.after(() => setEnv('PATCHLING_LLM_API_KEY', undefined));
  for (const apiKey of [undefined, '', 'mine']) {
    const keys = [];
    const client = async options => {
      keys.push(options.apiKey);
      assert.ok(!JSON.stringify(options).includes('from the environment'));
      return { choices: [{ message: { content: 'yes' } }] };
    };
    await generateDiff('', 'change', { apiKey, callLlm: client });
    await callLlmForApply('one.py', files['one.py'], patch, 'model', { apiKey, callLlm: client });
    if (apiKey !== '') await filterRelevant(files, 'edit', { apiKey, cache: false, callLlm: client });
    await smartapply(patch, files, { apiKey, callLlmForApply: async (_path, _text, _patch, _model, options) => {
      keys.push(options.apiKey);
      return 'print("new")\n';
    } });
    assert.deepEqual(keys, Array(apiKey === '' ? 3 : 4).fill(apiKey));
  }
});

test('a wrapper around the built-in client still finds the key in the environment', async t => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    sent.push(headers.Authorization);
    return Response.json({ choices: [{ message: { content: 'yes' } }] });
  });
  setEnv('PATCHLING_LLM_API_KEY', 'from the environment');
  t.after(() => setEnv('PATCHLING_LLM_API_KEY', undefined));
  const wrapped = { callLlm: options => callLlm(options) };
  await generateDiff('', 'change', wrapped);
  await filterRelevant(files, 'edit', { ...wrapped, cache: false });
  await generateDiff('', 'change', { callLlm });
  assert.deepEqual(sent, Array(3).fill('Bearer from the environment'));
  await assert.rejects(generateDiff('', 'change', { ...wrapped, apiKey: '' }), /PATCHLING_LLM_API_KEY/);
});

test('custom transport without a key receives no synthetic authorization header', async t => {
  setEnv('PATCHLING_LLM_API_KEY', 'from the environment');
  t.after(() => setEnv('PATCHLING_LLM_API_KEY', undefined));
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
