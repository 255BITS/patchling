import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterRelevant, createMemoryCache, openAIOptions } from '../src/index.js';
import { setEnv } from '../src/env.js';

const answer = probability => ({
  answers: [{ type: 'predicate', name: 'relevant', probability }],
  usage: { input_tokens: 35 },
});
const files = { 'color.txt': 'café\n' };
const goal = 'Change the shade';
const scored = { api: 'decisions', apiKey: 'direct' };

test('Decisions uses the fixed endpoint, input JSON, no redirects or chat options', async t => {
  setEnv('OPENAI_API_KEY', ' test-openai ');
  setEnv('PATCHLING_LLM_API_KEY', 'nano');
  setEnv('PATCHLING_LLM_BASE_URL', 'https://other.invalid');
  setEnv('PATCHLING_FILTER_MODEL', 'other-model');
  t.after(() => {
    for (const k of ['OPENAI_API_KEY', 'PATCHLING_LLM_API_KEY', 'PATCHLING_LLM_BASE_URL', 'PATCHLING_FILTER_MODEL']) {
      setEnv(k, undefined);
    }
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (...args) => {
    calls.push(args);
    return Response.json(answer(0.1));
  });
  const result = await filterRelevant(files, goal, { api: 'decisions' });
  assert.deepEqual(result.files, files);
  assert.equal(result.failedOpen, 0);
  assert.equal(result.decisions[0].probability, 0.1);
  assert.equal(result.billedTokens, 35);
  assert.equal(result.billedCompletionTokens, 0);
  assert.equal(calls.length, 1);
  const [[url, opts]] = calls;
  assert.equal(url, 'https://api.openai.com/v1/decisions');
  assert.equal(opts.method, 'POST');
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.headers.Authorization, 'Bearer test-openai');
  const body = JSON.parse(opts.body);
  assert.deepEqual(Object.keys(body).sort(), ['input', 'model', 'questions']);
  assert.equal(body.model, 'gpt-6-luna');
  assert.deepEqual(body.input, [{ role: 'user', content: [{ type: 'input_json',
    data: { task: goal, path: 'color.txt', contents: 'café\n' } }] }]);
  assert.equal(body.questions[0].type, 'predicate');
  assert.equal(body.questions[0].name, 'relevant');
  assert.doesNotMatch(opts.body, /test-openai|nano/);
});

test('replays the Python key at new thresholds without a second request', async () => {
  const cache = new Map();
  const result = await filterRelevant(files, goal, {
    ...openAIOptions({ apiKey: 'dummy' }), api: 'decisions', cache,
    callLlm: async () => answer(0.1),
  });
  assert.equal(result.failedOpen, 0);
  assert.deepEqual([...cache.keys()], ['accb733f2fe33049185a1ea13c432c5d09f6c3ec72da2c9d9ab860a6964326fa']);
  const cached = await filterRelevant(files, goal, { api: 'decisions', apiKey: '', cache, threshold: 0.5 });
  assert.deepEqual(cached.files, {});
  assert.equal(cached.decisions[0].cached, true);
  assert.equal(cached.decisions[0].probability, 0.1);
  assert.equal(cached.billedTokens, 0);
  const other = await filterRelevant(files, goal, {
    ...openAIOptions({ apiKey: 'dummy' }), cache, reasoningEffort: null,
    callLlm: async () => ({ choices: [{ message: { content: 'no' } }] }),
  });
  assert.equal(other.decisions[0].cached, false);
  assert.equal('probability' in other.decisions[0], false);
  assert.equal(cache.size, 2);
});

test('refusals, malformed answers and incomplete cache entries retain files uncached', async () => {
  for (const payload of [
    null, [], { answers: [{ type: 'refusal', name: 'relevant' }] },
    { answers: [{ type: 'predicate', name: 'other', probability: 0 }] },
    { answers: [...answer(0).answers, ...answer(1).answers] },
    ...[NaN, -0.01, 1.01, null, true, '0.3'].map(answer),
  ]) {
    const cache = createMemoryCache();
    let calls = 0;
    for (let i = 0; i < 2; i++) {
      const result = await filterRelevant(files, goal, {
        ...scored, cache, callLlm: async () => { calls++; return payload; },
      });
      assert.deepEqual(result.files, files);
      assert.equal(result.failedOpen, 1);
      if (payload?.usage) assert.equal(result.billedTokens, 35);
    }
    assert.equal(calls, 2);
  }
  const result = await filterRelevant(files, goal, {
    ...scored, cache: { get: () => ({ decision: 'no' }), put() {} }, callLlm: async () => answer(1),
  });
  assert.deepEqual(result.files, files);
  assert.equal(result.decisions[0].cached, false);
});

test('Decisions rejects conflicting provider settings and invalid options', async () => {
  for (const opts of [
    { api: 'invalid' }, { api: 'chat', threshold: 0 }, { model: 'other' },
    { reasoningEffort: 'none' }, { maxOutputTokens: 100 },
    { baseUrl: 'https://other.invalid' }, { baseUrl: 'https://api.openai.com.evil.invalid/v1' },
    ...[-0.01, 1.01, true, '0.2', NaN].map(threshold => ({ threshold })),
  ]) {
    await assert.rejects(filterRelevant({}, goal, { ...scored, ...opts }));
  }
  setEnv('PATCHLING_LLM_API_KEY', 'another-provider');
  setEnv('OPENAI_API_KEY', ' ');
  try {
    await assert.rejects(filterRelevant(files, goal, { api: 'decisions' }), /OPENAI_API_KEY/);
  } finally {
    setEnv('PATCHLING_LLM_API_KEY', undefined);
    setEnv('OPENAI_API_KEY', undefined);
  }
});

test('retries transient failures and stops queued requests on account rejection', async t => {
  const statuses = [503, 401];
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: statuses.shift() }));
  const result = await filterRelevant({ ...files, a: 'second file' }, goal, {
    ...scored, concurrency: 1, retries: 1, retryBaseMs: 0,
  });
  assert.equal(mock.mock.callCount(), 2);
  assert.equal(result.rejectedStatus, 401);
  assert.equal(result.failedOpen, 2);
});

test('injected predicate receives the caller signal and a preview, never its key', async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  let sent;
  await assert.rejects(filterRelevant(files, goal, {
    ...scored, signal, maxBytes: 3,
    callLlm: async req => {
      sent = req;
      controller.abort();
      return answer(1);
    },
  }), { name: 'AbortError' });
  assert.equal(sent.signal, signal);
  assert.equal('apiKey' in sent, false);
  assert.equal(sent.input[0].content[0].data.contents, 'caf');
  assert.match(sent.input[0].content[0].data.preview, /truncated/);
});
