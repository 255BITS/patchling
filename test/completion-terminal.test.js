import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callLlm, generateDiff } from '../src/index.js';

const frame = (data) => `data: ${JSON.stringify(data)}\n\n`;
function response(chunks, failure, cancel) {
  let index = 0;
  const state = { cancelled: 0, released: 0 };
  const reader = {
    async read() {
      if (index < chunks.length) return { value: new TextEncoder().encode(chunks[index++]), done: false };
      if (failure) throw failure;
      return { done: true };
    },
    async cancel() { state.cancelled += 1; return cancel?.(); },
    releaseLock() { state.released += 1; },
  };
  return { state, value: { ok: true, status: 200, headers: new Headers(), body: { getReader: () => reader } } };
}
const options = { apiKey: 'test-key', model: 'test-model', messages: [{ role: 'user', content: 'edit' }] };

test('a stream needs a text choice even if the provider sends DONE', async () => {
  for (const chunks of [[], [frame({ choices: [{ delta: { role: 'assistant' }, finish_reason: 'stop' }] })]]) {
    const stream = response([...chunks, 'data: [DONE]\n\n']);
    await assert.rejects(callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value }), /no assistant text/);
    assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
  }
});

test('a partial patch followed by a tool request or refusal cannot be treated as complete', async () => {
  for (const part of [{ tool_calls: [{ index: 0 }] }, { function_call: { name: 'example' } }, { refusal: 'declined' }]) {
    const stream = response([frame({ choices: [{ delta: { content: 'prefix' } }] }),
      frame({ choices: [{ delta: part }] }), 'data: [DONE]\n\n']);
    await assert.rejects(callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value }),
      { name: 'IncompleteCompletionError' });
    await assert.rejects(generateDiff('files', 'goal', { callLlm: async () => ({
      choices: [{ message: { content: 'prefix', ...part } }],
    }) }), { name: 'IncompleteCompletionError' });
  }
});

test('EOF before a terminal event rejects a usable diff prefix without replaying the request', async () => {
  const partial = '```diff\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n```';
  const stream = response([frame({ choices: [{ delta: { content: partial } }] })]);
  let requests = 0;
  await assert.rejects(generateDiff('two files', 'change both files', {
    ...options, onToken() {},
    callLlm: (req) => callLlm({ ...req, fetchImpl: async () => { requests += 1; return stream.value; } }),
  }), { name: 'IncompleteCompletionError' });
  assert.equal(requests, 1);
  assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
});

test('a terminal stop reason permits EOF-only providers and keeps the final usage', async () => {
  const stream = response([
    frame({ choices: [{ delta: { content: 'complete' } }] }),
    // Deliberately no final blank line or [DONE].
    'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { total_tokens: 7 } }),
  ]);
  const result = await callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value });
  assert.equal(result.choices[0].message.content, 'complete');
  assert.equal(result.usage.total_tokens, 7);
  assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
});

test('[DONE] completes legacy compatible streams without reading another chunk', async () => {
  const stream = response([frame({ choices: [{ delta: { content: 'complete' } }] }) + 'data: [DONE]\n\n'], new Error('must not read past DONE'));
  const result = await callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value });
  assert.equal(result.choices[0].message.content, 'complete');
  assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
});

for (const reason of ['length', 'content_filter', 'tool_calls', 'cancelled', 'error']) {
  test(`explicit ${reason} is incomplete even when followed by DONE`, async () => {
    const stream = response([frame({ choices: [{ delta: { content: 'prefix' }, finish_reason: reason }] }) + 'data: [DONE]\n\n']);
    await assert.rejects(callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value }), { name: 'IncompleteCompletionError' });
    assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
  });
  test(`non-streaming ${reason} is not passed off as a complete answer`, async () => {
    await assert.rejects(callLlm({ ...options, fetchImpl: async () => Response.json({
      choices: [{ message: { content: 'prefix' }, finish_reason: reason }],
    }) }), { name: 'IncompleteCompletionError' });
  });
}

test('reader interruption propagates without retry and releases the response', async () => {
  const aborted = new DOMException('cancelled', 'AbortError');
  const stream = response([frame({ choices: [{ delta: { content: 'prefix' } }] })], aborted);
  let requests = 0;
  await assert.rejects(callLlm({ ...options, onToken() {}, fetchImpl: async () => { requests += 1; return stream.value; } }), (error) => error === aborted);
  assert.equal(requests, 1);
  assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
});

test('a throwing token consumer still cancels and releases the response', async () => {
  const stream = response([frame({ choices: [{ delta: { content: 'prefix' } }] })]);
  await assert.rejects(callLlm({ ...options, onToken() { throw new Error('consumer failed'); }, fetchImpl: async () => stream.value }), /consumer failed/);
  assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
});

for (const complete of [true, false]) {
  test(`stalled transport cancellation does not delay ${complete ? 'completion' : 'incomplete-stream rejection'}`, { timeout: 1000 }, async () => {
    const stream = response([frame({ choices: [{ delta: { content: 'prefix' } }] }) + (complete ? 'data: [DONE]\n\n' : '')], null, () => new Promise(() => {}));
    const pending = callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value });
    if (complete) assert.equal((await pending).choices[0].message.content, 'prefix');
    else await assert.rejects(pending, { name: 'IncompleteCompletionError' });
    assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
  });
}

test('a malformed content event cannot silently drop a fragment before DONE', async () => {
  const stream = response([frame({ choices: [{ delta: { content: 'prefix' } }] }),
    'data: {"choices":\n\ndata: [DONE]\n\n']);
  await assert.rejects(callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value }),
    { name: 'IncompleteCompletionError' });
  assert.deepEqual(stream.state, { cancelled: 1, released: 1 });
});

test('CR and split CRLF frame content and usage without duplicate dispatch', async () => {
  const stream = response([': comment\r', '\ndata: {"choices":\r', 'data: [{"delta":{"content":"ok"}}]}\r\r',
    'data: {"choices":[],"usage":{"total_tokens":4}}\r', '\n\r', '\ndata: [DONE]\r\r']);
  const tokens = [];
  const result = await callLlm({ ...options, onToken: t => tokens.push(t), fetchImpl: async () => stream.value });
  assert.deepEqual(tokens, ['ok']);
  assert.equal(result.usage.total_tokens, 4);
});

for (const reason of ['max_tokens', 'refusal', 'model_context_window_exceeded', 'pause_turn']) {
  test(`Anthropic ${reason} cannot publish a partial text result`, async () => {
    await assert.rejects(callLlm({ ...options, baseUrl: 'https://api.anthropic.com',
      fetchImpl: async () => Response.json({ stop_reason: reason, usage: { input_tokens: 2, output_tokens: 5 },
        content: [{ type: 'text', text: 'partial' }] }),
    }), { name: 'IncompleteCompletionError' });
  });
}

test('Anthropic retries a transient response and assembles every text block in order', async () => {
  let requests = 0, cancelled = 0;
  const reply = await callLlm({ ...options, baseUrl: 'https://api.anthropic.com', maxRetries: 1,
    fetchImpl: async () => ++requests === 1
      ? { ok: false, status: 503, headers: new Headers({ 'retry-after': '0' }),
          body: { async cancel() { cancelled++; } }, json: async () => ({ error: 'busy' }) }
      : Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'first\n' },
        { type: 'text', text: 'second' }], usage: { input_tokens: 1, output_tokens: 2 } }),
  });
  assert.equal(reply.choices[0].message.content, 'first\nsecond');
  assert.equal(requests, 2);
  assert.equal(cancelled, 1);
});

test('injected generation and repair clients cannot return a length-limited choice as complete', async () => {
  const { callLlmForApply } = await import('../src/gptdiff.js');
  const callLlm = async () => ({ choices: [{ message: { content: 'prefix' }, finish_reason: 'length' }] });
  await assert.rejects(generateDiff('source', 'edit', { callLlm }), { name: 'IncompleteCompletionError' });
  await assert.rejects(callLlmForApply('f', 'before', 'diff', 'test', { callLlm }), { name: 'IncompleteCompletionError' });
});

test('a final choice accepts its last token but rejects later content', async () => {
  const stream = response([frame({ choices: [{ delta: { content: 'final' }, finish_reason: 'stop' }] }),
    frame({ choices: [{ delta: { content: 'late' } }] }) + 'data: [DONE]\n\n']);
  const tokens = [];
  await assert.rejects(callLlm({ ...options, onToken: t => tokens.push(t), fetchImpl: async () => stream.value }),
    { name: 'IncompleteCompletionError' });
  assert.deepEqual(tokens, ['final']);
});

test('missing assistant text is a readable generation or repair error', async () => {
  const { callLlmForApply } = await import('../src/gptdiff.js');
  for (const value of [undefined, {}, { choices: [] }, { choices: [{ message: { content: null } }] }]) {
    const callLlm = async () => value;
    await assert.rejects(generateDiff('source', 'edit', { callLlm }), /no assistant text/);
    await assert.rejects(callLlmForApply('f', 'before', 'diff', 'test', { callLlm }), /no assistant text/);
  }
});

test('a non-text delta cannot be skipped in an otherwise valid stream', async () => {
  const stream = response([frame({ choices: [{ delta: { content: ['missing fragment'] } }] }) + 'data: [DONE]\n\n']);
  await assert.rejects(callLlm({ ...options, onToken() {}, fetchImpl: async () => stream.value }),
    { name: 'IncompleteCompletionError' });
  assert.equal(stream.state.released, 1);
});
