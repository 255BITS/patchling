import test from 'node:test';
import assert from 'node:assert/strict';
import { measure, models, readCases, table } from '../benchmark/compare/methods.js';
import { discover, meteredClient } from '../benchmark/compare/providers.js';

const edit = { id: 'tiny', original: { 'a.txt': 'one\n' }, expected: { 'a.txt': 'two\n' },
  patch: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n' };
const response = (content, reason = 'stop') => ({
  choices: [{ finish_reason: reason, message: { content } }],
  usage: { prompt_tokens: 15, completion_tokens: 2, cost: 0.001 },
});

test('paired offline replays catch byte differences and account for truncation', async () => {
  const rows = [];
  const forbidden = () => { throw new Error('Unexpected request'); };
  for (const method of ['offline', 'smartapply']) {
    const row = await measure(method, edit, forbidden);
    assert.equal(row.outcome, 'correct');
    assert.equal(row.calls.length, 0);
    rows.push(row);
  }
  for (const method of ['morph', 'frontier']) {
    const row = await measure(method, edit, async ({ model, messages }) => {
      assert.equal(model, models[method]);
      assert.ok(JSON.stringify(messages).includes('-one'));
      return response(method === 'morph' ? 'two' : 'two\n');
    });
    assert.equal(row.outcome, method === 'morph' ? 'wrong' : 'correct');
    assert.equal(row.calls[0].usd, 0.001);
    rows.push(row);
  }
  const cut = await measure('frontier', edit, async () => response('two\n', 'length'));
  assert.equal(cut.outcome, 'refused');
  assert.equal(cut.calls[0].usd, 0.001);
  assert.match(table(rows), /morph \| 0 \/ 1.*1\.0000/);
});

test('production smartapply fallback runs its own prompt and intent checks', async () => {
  const stale = { ...edit, original: { 'a.txt': 'keep\none\n' },
    expected: { 'a.txt': 'keep\ntwo' }, patch: edit.patch.replace('-one', ' keep\n-ONE') };
  const offline = await measure('offline', stale);
  assert.equal(offline.outcome, 'deferred');
  assert.equal(offline.fallbackFiles, 1);
  const live = await measure('smartapply', stale, async ({ messages }) => {
    assert.ok(messages[0].content.includes('Apply ONLY'));
    return response('keep\ntwo');
  });
  assert.equal(live.outcome, 'correct');
  assert.equal(live.fallbackFiles, 1);
  assert.equal(live.calls.length, 1);
});

test('multi-file refusal waits for sibling charges and counts the entire case once', async () => {
  const multi = { ...edit, patch: edit.patch + edit.patch.replaceAll('a.txt', 'b.txt') };
  const row = await measure('frontier', multi, async ({ messages }) => {
    if (messages[0].content.includes('a.txt')) return response('', 'content_filter');
    await new Promise((resolve) => setTimeout(resolve, 1));
    return response('two\n');
  });
  assert.equal(row.outcome, 'refused');
  assert.deepEqual(row.calls.map((call) => call.usd), [0.001, 0.001]);
});

test('both public corpus shapes load and duplicate IDs fail before inference', () => {
  assert.deepEqual(readCases([edit]), [edit]);
  assert.deepEqual(readCases({ examples: [{ name: edit.id, diff: edit.patch,
    original: edit.original, expected: edit.expected }] }), [edit]);
  assert.throws(() => readCases([edit, edit]), /duplicate/);
});

test('a transport error with unknown billing retains its reservation and blocks a second request', async (t) => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network'); });
  const catalog = { data: [{ id: models.frontier,
    pricing: { currency: 'USD', unit: 'per_million_tokens', prompt: 1, completion: 2 } }] };
  const routes = await discover(['frontier'], async () => Response.json(catalog));
  const events = [];
  let calls = 0;
  const old = process.env.NANOGPT_API_KEY;
  process.env.NANOGPT_API_KEY = 'test-key';
  t.after(() => {
    if (old === undefined) delete process.env.NANOGPT_API_KEY;
    else process.env.NANOGPT_API_KEY = old;
  });
  const request = meteredClient(routes, { budget: 0.006, maxTokens: 128,
    record: (event) => events.push(event),
    fetchImpl: async () => { calls++; throw new Error('connection lost'); } });
  const input = { model: models.frontier, messages: [{ role: 'user', content: 'hello' }] };
  await assert.rejects(request(input), /connection lost/);
  await assert.rejects(request(input), /budget/);
  assert.equal(calls, 1);
  assert.deepEqual(events.map((event) => event.event), ['reserve']);
});

test('a differently labeled unified diff rewrites the supplied original', async () => {
  const renamedLabel = { ...edit, patch: edit.patch.replace('+++ b/a.txt', '+++ after.txt\t2025-01-01') };
  for (const method of ['frontier', 'glm', 'morph']) {
    const row = await measure(method, renamedLabel, async ({ messages }) => {
      assert.ok(messages.some((message) => message.content.includes('a.txt')));
      if (method === 'morph') assert.match(messages[0].content, /<code>one\n<\/code>/);
      else assert.equal(JSON.parse(messages[1].content).source, 'one\n');
      return response('two\n');
    });
    assert.equal(row.outcome, 'correct');
  }
});

test('errors remain in the denominator and an unresolved charge suppresses the rate', async () => {
  const row = await measure('glm', edit, async () => {
    throw Object.assign(new Error('Inference HTTP 502'), { httpStatus: 502 });
  });
  assert.equal(row.outcome, 'error');
  assert.equal(row.httpStatus, 502);
  assert.equal(row.calls[0].usd, null);
  assert.match(table([row]), /glm \| 0 \/ 1 \| 0.0%.*unknown/);
});
