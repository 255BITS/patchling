import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateDiff, smartapply, smartapplyDetailed, filterRelevant, openAIOptions } from '../src/index.js';
import { callLlm } from '../src/llm.js';

const model = 'gpt-6.3-astra';
const messages = [{ role: 'user', content: 'yes or no' }];

async function wire(opts) {
  let sent;
  await callLlm({
    model, messages, temperature: 0, reasoningEffort: 'low', ...opts,
    fetchImpl: async (url, { body }) => {
      sent = JSON.parse(body);
      assert.equal(url, opts.baseUrl.replace(/\/+$/, '') + '/chat/completions');
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'yes' } }] });
    },
  });
  return sent;
}

test('GPT-6 requests to OpenAI omit temperature and only send a cap when supplied', async () => {
  const baseUrl = 'https://API.OPENAI.COM:443/v1/';
  const expected = { model, messages, reasoning_effort: 'low' };
  assert.deepEqual(await wire({ baseUrl }), expected);
  assert.deepEqual(await wire({ baseUrl, maxTokens: 1024 }), { ...expected, max_completion_tokens: 1024 });
});

test('a model or a proxy with a similar name keeps its chosen sampling settings', async () => {
  for (const [baseUrl, id] of [
    ['https://compatible.test/api.openai.com/v1', model],
    ['https://api.openai.com.test/v1', model],
    ['https://api.openai.com:444/v1', model],
    ['https://api.openai.com/v1', 'gpt-60-local'],
    ['https://nano-gpt.com/api/v1', 'tencent/hy4-flash'],
  ]) {
    assert.deepEqual(await wire({ baseUrl, model: id, maxTokens: 384 }), {
      model: id, messages, temperature: 0, max_tokens: 384, reasoning_effort: 'low',
    });
  }
});

const patch = '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n';

function capture(t, replies) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    sent.push({ url, body: JSON.parse(body), key: headers.Authorization });
    const content = replies.shift();
    assert.ok(content, 'unexpected extra request');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  return sent;
}

test('generation, filtering and model-assisted repair send independent efforts', async (t) => {
  const sent = capture(t, ['yes', '```diff\n' + patch + '```', 'new\n', 'new\n']);
  const opts = { apiKey: 'selected', baseUrl: 'https://api.openai.com/v1', maxTokens: 4096 };
  const files = { 'a.txt': 'old\n' };
  const luna = { ...opts, model: 'gpt-6-luna', reasoningEffort: 'none' };
  await filterRelevant(files, 'change', { ...luna, reasoningEffort: 'low' });
  const proposed = await generateDiff('file', 'change', { ...opts, model, reasoningEffort: 'xhigh' });
  const apply = { ...luna, forceLlm: true };
  const result = await smartapply(proposed, files, apply);
  assert.deepEqual(result, { 'a.txt': 'new\n' });
  assert.deepEqual((await smartapplyDetailed(proposed, files, apply)).files, result);
  assert.deepEqual(sent.map(({ body }) => [body.model, body.reasoning_effort]), [
    [luna.model, 'low'], [model, 'xhigh'], [luna.model, 'none'], [luna.model, 'none'],
  ]);
  for (const { url, body, key } of sent) {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(key, 'Bearer selected');
    assert.ok(body.max_completion_tokens > 0);
    assert.equal('temperature' in body || 'max_tokens' in body, false);
  }
});

test('default NanoGPT generation and repair keep credentials and wire format', async (t) => {
  const sent = capture(t, ['```diff\n' + patch + '```', 'new\n']);
  const original = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'unrelated';
  t.after(() => {
    if (original === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = original;
  });
  const opts = { apiKey: 'nano', maxTokens: 2048 };
  const diff = await generateDiff('file', 'change', opts);
  await smartapply(diff, { 'a.txt': 'old\n' }, { ...opts, forceLlm: true });
  assert.equal(sent.length, 2);
  for (const { url, body, key } of sent) {
    assert.equal(url, 'https://nano-gpt.com/api/v1/chat/completions');
    assert.equal(key, 'Bearer nano');
    assert.equal(body.model, 'tencent/hy4-flash');
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'temperature']);
  }
});

test('openAIOptions pins the OpenAI origin and never reuses a NanoGPT credential', async (t) => {
  const sent = capture(t, ['```diff\n' + patch + '```']);
  const original = process.env.OPENAI_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = original;
    delete process.env.PATCHLING_LLM_API_KEY;
    delete process.env.PATCHLING_LLM_BASE_URL;
  });
  process.env.PATCHLING_LLM_API_KEY = 'nano';
  process.env.PATCHLING_LLM_BASE_URL = 'https://proxy.test/v1';
  delete process.env.OPENAI_API_KEY;
  assert.throws(() => openAIOptions(), /OPENAI_API_KEY/);
  assert.equal(openAIOptions({ apiKey: ' explicit ' }).apiKey, 'explicit');
  process.env.OPENAI_API_KEY = 'direct';
  assert.throws(() => openAIOptions({ apiKey: '' }), /OPENAI_API_KEY/);
  assert.equal(openAIOptions().model, 'gpt-6-luna');
  await generateDiff('file', 'edit', openAIOptions({ model, reasoningEffort: 'xhigh' }));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(sent[0].key, 'Bearer direct');
  assert.equal(sent[0].body.reasoning_effort, 'xhigh');
  assert.equal(process.env.PATCHLING_LLM_API_KEY, 'nano');
});
