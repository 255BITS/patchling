import { test } from 'node:test';
import assert from 'node:assert/strict';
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
