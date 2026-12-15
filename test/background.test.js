import test from 'node:test';
import assert from 'node:assert/strict';
import { generateDiff, openAIOptions, filterRelevant } from '../src/index.js';
import { setEnv } from '../src/env.js';

const url = 'https://api.openai.com/v1/responses';
const patch = '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new';
const accepted = { id: 'resp_abc-123', status: 'queued' };
const message = {
  type: 'message', role: 'assistant', status: 'completed', phase: 'final_answer',
  content: [{ type: 'output_text', text: '```diff\n' + patch + '\n```' }],
};
const final = {
  ...accepted, status: 'completed', output: [{ type: 'reasoning' }, message],
  usage: { input_tokens: 125, output_tokens: 50, total_tokens: 175 },
};
const options = { apiKey: 'direct-test', model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' };
const generate = (opts, overrides) => generateDiff('File: a.txt\nContent:\nold', 'edit',
  { ...openAIOptions(options), openAIBackground: opts, ...overrides });

function stub(t, replies) {
  const requests = [], delays = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, ...init });
    const value = replies.shift();
    if (!value) return new Response(null, { status: 401 });
    if (value instanceof Error) throw value;
    return value instanceof Response ? value : Response.json(value);
  });
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    delays.push(ms);
    queueMicrotask(fn);
    return 0;
  });
  return { requests, delays };
}

test('a queued diff uses one POST, recovers lost reads and returns only final text and usage', async t => {
  const commentary = { ...message, phase: 'commentary' };
  const interrupted = new Response(new ReadableStream({ start(c) { c.error(new TypeError('lost')); } }));
  const { requests, delays } = stub(t, [accepted, new Error('dropped'), interrupted,
    new Response(null, { status: 429, headers: { 'retry-after': '12' } }), new Response(null, { status: 503 }),
    { ...accepted, status: 'in_progress' }, { ...final, output: [commentary, ...final.output] }]);
  let usage;
  const result = await generate({}, { onUsage: v => { usage = v; }, maxTokens: 5000, temperature: 0.5,
    images: [{ media_type: 'image/png', data: 'ZmFrZQ==' }] });
  assert.equal(result.trim(), patch);
  assert.deepEqual(usage, { promptTokens: 125, completionTokens: 50, totalTokens: 175 });
  assert.equal(requests.length, 7);
  assert.ok(delays.includes(12000));
  for (const [i, r] of requests.entries()) {
    assert.equal(r.url, i ? url + '/' + accepted.id : url);
    assert.equal(r.method, i ? 'GET' : 'POST');
    assert.equal(r.headers.Authorization, 'Bearer direct-test');
    assert.equal(r.redirect, 'manual');
    if (i) assert.equal(r.body, undefined);
  }
  const body = JSON.parse(requests[0].body);
  assert.ok(body.background && body.store === false && body.instructions);
  assert.equal(body.model, options.model);
  assert.deepEqual(body.reasoning, { effort: 'xhigh' });
  assert.equal(body.max_output_tokens, 5000);
  for (const key of ['temperature', 'service_tier', 'background_options', 'tools', 'stream']) assert.ok(!(key in body));
  const [text, image] = body.input[0].content;
  assert.equal(text.type, 'input_text');
  assert.ok(text.text.includes('File: a.txt'));
  assert.deepEqual(image, { type: 'input_image', image_url: 'data:image/png;base64,ZmFrZQ==' });
});

for (const completionWindow of ['2h', '8h']) {
  test(`${completionWindow} uses Standard and reduces polling while queued`, async t => {
    const { requests, delays } = stub(t, [...Array(13).fill(accepted), { ...accepted, status: 'in_progress' }, final]);
    assert.equal((await generate({ completionWindow })).trim(), patch);
    const body = JSON.parse(requests[0].body);
    assert.deepEqual(body.background_options, { completion_window: completionWindow });
    assert.equal(body.service_tier, 'default');
    assert.equal(typeof body.input[0].content, 'string');
    assert.equal(delays.at(-2), 60000);
    assert.equal(delays.at(-1), 10000);
    assert.equal(requests.filter(r => r.method === 'POST').length, 1);
  });
}

test('reject invalid options or mixed credentials before sending anything', async t => {
  const { requests } = stub(t, []);
  for (const completionWindow of ['3h', '__proto__', 'constructor', null]) {
    await assert.rejects(generate({ completionWindow }), /completionWindow/);
  }
  for (const timeoutMs of [0, -1, 1.5, 2147483648, NaN]) {
    await assert.rejects(generate({ timeoutMs }), /timeoutMs/);
  }
  await assert.rejects(generate({}, { onToken() {} }), /onToken/);
  await assert.rejects(generate({}, { baseUrl: 'https://elsewhere.invalid' }), /credentials/);
  await assert.rejects(generate({}, { apiKey: undefined }), /credentials/);
  await assert.rejects(generate({}, { callLlm() {} }), /callLlm/);
  await assert.rejects(generate('2h'), /options object/);
  await assert.rejects(generateDiff('file', 'edit', { openAIBackground: {} }), /credentials/);
  await assert.rejects(generate({}, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(requests.length, 0);
});

test('no ambient NanoGPT key or endpoint crosses into a background generation', async t => {
  const { requests } = stub(t, [final]);
  const names = ['OPENAI_API_KEY','PATCHLING_LLM_API_KEY','PATCHLING_LLM_BASE_URL'];
  t.after(() => names.forEach(k => setEnv(k, undefined)));
  setEnv('OPENAI_API_KEY', '');
  setEnv('PATCHLING_LLM_API_KEY', 'other-secret');
  setEnv('PATCHLING_LLM_BASE_URL', 'https://elsewhere.invalid');
  await assert.rejects(generateDiff('file', 'edit', { openAIBackground: {} }), /credentials/);
  setEnv('OPENAI_API_KEY', 'direct');
  await generateDiff('file', 'edit', { ...openAIOptions(), openAIBackground: {} });
  assert.equal(requests[0].url, url);
  assert.equal(requests[0].headers.Authorization, 'Bearer direct');
  assert.equal(JSON.parse(requests[0].body).model, 'gpt-6-luna');
});

test('reusing the model settings for selection never queues a background job', async t => {
  const { requests } = stub(t, [{
    answers: [{ type: 'predicate', name: 'relevant', probability: 0.9 }],
    usage: { input_tokens: 35 },
  }]);
  const shared = { ...openAIOptions({ apiKey: 'direct-test' }), openAIBackground: { completionWindow: '8h' } };
  const result = await filterRelevant({ 'a.txt': 'old' }, 'edit', { ...shared, api: 'decisions' });
  assert.equal(result.failedOpen, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.openai.com/v1/decisions');
  assert.ok(!requests[0].body.includes('background'));
});

test('submission errors, redirects, ID changes and refusals cannot produce or resubmit a patch', async t => {
  const queue = [];
  const { requests } = stub(t, queue);
  for (const items of [
    [new Error('sensitive')], [new Response('sensitive', { status: 500 })],
    [new Response('sensitive', { status: 400 })],
    [new Response('sensitive', { status: 307, headers: { location: 'https://elsewhere.invalid' } })],
    [{ ...accepted, id: '../tasks' }], [accepted, { ...final, id: 'resp_other' }],
    [accepted, new Response('sensitive', { status: 404 })],
    [accepted, new Response('sensitive')], [{ ...final, status: 'incomplete' }],
    [{ ...final, error: { message: 'sensitive' } }], [{ ...final, incomplete_details: { reason: 'limit' } }],
    [{ ...final, output: [{ ...message, phase: 'commentary' }] }],
    [{ ...final, output: [message, { type: 'function_call' }] }],
    [{ ...final, output: [{ ...message, status: 'incomplete' }] }],
    [{ ...final, output: [{ ...message, content: [...message.content, { type: 'refusal' }] }] }],
  ]) {
    requests.length = 0;
    queue.push(...items);
    await assert.rejects(generate({ completionWindow: '2h' }), e => !/sensitive|direct-test|resp_other/.test(e.message));
    assert.equal(requests.length, items.length);
    assert.equal(requests.filter(r => r.method === 'POST').length, 1);
  }
});

test('stopping a wait leaves the submitted proposal alone', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => { calls.push(url); return Response.json(accepted); });
  await assert.rejects(generate({ completionWindow: '8h', timeoutMs: 30 }), /Timed out.*paid/);
  assert.deepEqual(calls, [url]);
  const c = new AbortController();
  const pending = generate({}, { signal: c.signal });
  c.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(calls, [url, url]);
});
