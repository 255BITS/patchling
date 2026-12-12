import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { callLlm, filterRelevant, generateDiff, smartapply } from '../src/index.js';

const abortError = { name: 'AbortError' };
const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}.txt`, 'old\n']));
const diff = Object.keys(files).map((path) =>
  `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`,
).join('');

test('pre-aborted calls reject before doing work, including empty input and skipped files', async () => {
  const signal = AbortSignal.abort();
  const unused = () => assert.fail('unexpected model call');
  await assert.rejects(generateDiff('', 'change', { signal, callLlm: unused }), abortError);
  await assert.rejects(smartapply('', {}, { signal }), abortError);
  await assert.rejects(filterRelevant({ 'yarn.lock': '' }, 'find', { signal, onDecision: unused }), abortError);
});

test('generateDiff aborts mid-stream, cancels the body and releases a pending reader', { timeout: 1500 }, async () => {
  const controller = new AbortController();
  let cancelCount = 0;
  const body = new ReadableStream({
    start(stream) {
      const event = { choices: [{ delta: { content: 'partial' } }] };
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    cancel() { cancelCount++; },
  });
  const { promise: firstToken, resolve: onToken } = Promise.withResolvers();
  const result = generateDiff('', 'change', {
    signal: controller.signal,
    onToken,
    onUsage: () => assert.fail('unexpected usage'),
    callLlm: (request) => callLlm({
      ...request,
      fetchImpl: async (_, init) => {
        assert.equal(init.signal, controller.signal);
        return new Response(body);
      },
    }),
  });
  assert.equal(await firstToken, 'partial');
  assert.equal(body.locked, true);
  controller.abort('user cancelled');
  await assert.rejects(result, abortError);
  assert.equal(cancelCount, 1);
  assert.equal(body.locked, false);
});

test('Anthropic fetch receives the signal and aborts before the response arrives', async () => {
  const controller = new AbortController();
  const result = callLlm({
    baseUrl: 'https://api.anthropic.com', model: 'test', messages: [], signal: controller.signal,
    fetchImpl: async (_, init) => {
      assert.equal(init.signal, controller.signal);
      return new Promise(() => {});
    },
  });
  controller.abort();
  await assert.rejects(result, abortError);
});

for (const concurrency of [undefined, 3, 1]) {
  test(`smartapply bounds 60 files at ${concurrency ?? 'the default of 8'} in flight`, async () => {
    const gate = Promise.withResolvers();
    let active = 0;
    let peak = 0;
    const seen = new Set();
    const result = smartapply(diff, files, {
      concurrency, forceLlm: true,
      callLlmForApply: async (path) => {
        seen.add(path);
        peak = Math.max(peak, ++active);
        await gate.promise;
        active--;
        return 'new';
      },
    });
    await nextTurn();
    assert.equal(active, concurrency ?? 8);
    gate.resolve();
    const updated = await result;
    assert.equal(peak, concurrency ?? 8);
    assert.equal(seen.size, 60);
    for (const path of seen) assert.equal(updated[path], 'new');
  });
}

test('smartapply suppresses late tokens from a sibling after rejection', { timeout: 1500 }, async () => {
  for (const signal of [undefined, new AbortController().signal]) {
    const failure = new Error('provider refused');
    const started = Promise.withResolvers();
    const emitted = [];
    let calls = 0;
    let pending;
    await assert.rejects(smartapply(diff, files, {
      signal, concurrency: 2, forceLlm: true, onToken: text => emitted.push(text),
      async callLlmForApply(path, file, patch, model, options) {
        if (++calls === 1) { await started.promise; throw failure; }
        pending = options;
        started.resolve();
        return new Promise(() => {});
      },
    }), error => error === failure);
    assert.equal(calls, 2);
    assert.equal(pending.signal.aborted, !signal);
    pending.onToken('late');
    assert.deepEqual(emitted, []);
  }
});

test('smartapply rejects invalid limits and never dispatches queued files after abort', async () => {
  for (const concurrency of [0, -1, 1.5, Infinity]) {
    await assert.rejects(smartapply('', {}, { concurrency }), /positive integer/);
  }
  const controller = new AbortController();
  const running = [];
  const result = smartapply(diff, files, {
    signal: controller.signal, concurrency: 2, forceLlm: true,
    callLlmForApply: async (path, original, patch, model, options) => {
      assert.equal(options.signal, controller.signal);
      running.push(path);
      return new Promise(() => {});
    },
  });
  await nextTurn();
  controller.abort();
  await assert.rejects(result, abortError);
  assert.equal(running.length, 2);
  assert.equal(files[running[0]], 'old\n');
});

for (const filter of [false, true]) {
  test(`${filter ? 'filterRelevant' : 'generateDiff'} aborts retry backoff before another request`, { timeout: 1500 }, async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    let calls = 0;
    const opts = {
      apiKey: 'test', signal: controller.signal, retryBaseMs: 30_000,
      callLlm: async (req) => {
        assert.equal(req.signal, controller.signal);
        calls++;
        if (filter) {
          started.resolve();
          throw new Error('timeout');
        }
        return callLlm({ ...req, retryBaseMs: 30_000, fetchImpl: async () => {
          started.resolve();
          return new Response('', { status: 503 });
        } });
      },
    };
    const result = filter
      ? filterRelevant(files, 'classify', { ...opts, concurrency: 1, onDecision: () => assert.fail('unexpected fallback') })
      : generateDiff('', 'edit', opts);
    await started.promise;
    await nextTurn();
    controller.abort();
    await assert.rejects(result, abortError);
    assert.equal(calls, 1);
  });
}

test('filterRelevant aborts an in-flight classification without emitting or caching it', { timeout: 1500 }, async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  let attempts = 0;
  let decisions = 0;
  let writes = 0;
  const result = filterRelevant(files, 'classify', {
    apiKey: 'test', signal: controller.signal, concurrency: 1,
    cache: { get: async () => undefined, put: async () => { writes++; } },
    onDecision() { decisions++; },
    callLlm(request) {
      assert.equal(request.signal, controller.signal);
      attempts++;
      started.resolve();
      return response.promise;
    },
  });
  await started.promise;
  controller.abort();
  await assert.rejects(result, abortError);
  response.resolve({ choices: [{ message: { content: 'yes' } }] });
  await nextTurn();
  assert.equal(attempts, 1);
  assert.equal(decisions, 0);
  assert.equal(writes, 0);
});

test('filterRelevant can abort a pending cache read before contacting the provider', { timeout: 1500 }, async () => {
  const controller = new AbortController();
  const reading = Promise.withResolvers();
  const result = filterRelevant(files, 'classify', {
    signal: controller.signal,
    cache: { get() { reading.resolve(); return new Promise(() => {}); }, put() {} },
    callLlm: () => assert.fail('unexpected request'),
  });
  await reading.promise;
  controller.abort();
  await assert.rejects(result, abortError);
});

for (const phase of ['generate', 'apply']) {
  test(`${phase} ignores tokens emitted by a client after cancellation`, async () => {
    const controller = new AbortController(), tokens = [], started = Promise.withResolvers();
    const client = options => {
      started.resolve(options.onToken);
      return new Promise(() => {});
    };
    const options = { signal: controller.signal, onToken: text => tokens.push(text) };
    const pending = phase === 'generate'
      ? generateDiff('files', 'edit', { ...options, callLlm: client })
      : smartapply('--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+new', { f: 'old\n' }, {
        ...options, forceLlm: true, callLlmForApply: (_p, _o, _d, _m, opts) => client(opts),
      });
    const emit = await started.promise;
    emit('before abort'); controller.abort();
    await assert.rejects(pending, abortError);
    emit('late');
    assert.deepEqual(tokens, ['before abort']);
  });
}
