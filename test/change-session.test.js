import test from 'node:test';
import assert from 'node:assert/strict';
import { createChangeSession } from '../src/change-session.js';

const diff = '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-before\n+after';
const response = { choices: [{ message: { content: '\x60\x60\x60diff\n' + diff + '\n\x60\x60\x60' } }] };
const before = { 'a.txt': 'before\n' };
const after = { 'a.txt': 'after\n' };
const ok = { callLlm: async () => response };

test('only approval commits the preview, and a failed later request preserves undo', async () => {
  const session = createChangeSession(before);
  await session.generate('edit', ok);
  assert.deepEqual(session.getSnapshot().files, before);
  assert.deepEqual(session.getSnapshot().proposedFiles, after);
  assert.ok(Object.isFrozen(session.getSnapshot().proposedFiles));
  assert.equal(session.apply(), true);
  assert.equal(session.apply(), false);
  await session.generate('edit again', { callLlm: async () => { throw Error('connection lost'); } });
  assert.equal(session.getSnapshot().error, 'connection lost');
  assert.deepEqual(session.getSnapshot().files, after);
  assert.equal(session.undo(), true);
  assert.deepEqual(session.getSnapshot().files, before);
  assert.equal(session.undo(), false);
});

test('a newer request wins over stale generation, late tokens and errors', async () => {
  const session = createChangeSession(before);
  const old = Promise.withResolvers();
  let write;
  const pending = session.generate('one', { callLlm: ({ onToken }) => {
    write = onToken; write('partial'); return old.promise;
  } });
  assert.equal(session.getSnapshot().diff, 'partial');
  await session.generate('two', ok);
  write('late');
  old.reject(Error('late error'));
  await pending;
  assert.equal(session.getSnapshot().status, 'review');
  assert.equal(session.getSnapshot().diff, diff + '\n');
});

test('an edit during smartapply keeps the new file map; discard cancels a review', async () => {
  const session = createChangeSession(before);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const options = { ...ok, model: 'diff-model', apply: { model: 'apply-model',
    forceLlm: true, callLlmForApply(_path, _content, _diff, model) {
      assert.equal(model, 'apply-model'); started.resolve(); return finish.promise;
    },
  } };
  const pending = session.generate('edit', options);
  options.apply.model = 'late-choice';
  await started.promise;
  assert.equal(session.apply(), false);
  session.setFiles({ ...before, 'manual.txt': 'keep' });
  finish.resolve('obsolete');
  await pending;
  assert.equal(session.apply(), false);
  assert.deepEqual(session.getSnapshot().files, { ...before, 'manual.txt': 'keep' });

  await session.generate('edit', ok);
  session.discard();
  assert.equal(session.getSnapshot().proposedFiles, null);
  assert.equal(session.apply(), false);
});

test('a host echo preserves undo; a different map invalidates it', async () => {
  const session = createChangeSession(before);
  await session.generate('edit', ok);
  session.apply();
  session.setFiles({ ...after });
  assert.equal(session.getSnapshot().canUndo, true);
  session.setFiles({ 'manual.txt': '' });
  assert.equal(session.undo(), false);
});

test('discard aborts pending generation and the returned promise settles', { timeout: 1000 }, async () => {
  const session = createChangeSession(before);
  let request;
  const pending = session.generate('one', { callLlm: options => {
    request = options; return new Promise(() => {});
  } });
  session.discard();
  assert.equal(request.signal?.aborted, true);
  request.onToken('late');
  await pending;
  assert.equal(session.getSnapshot().status, 'idle');
  assert.equal(session.getSnapshot().diff, '');
});

test('aborting the overall change during preparation cannot publish a review', async () => {
  const controller = new AbortController(), session = createChangeSession(before);
  let calls = 0;
  session.subscribe(() => {
    if (session.getSnapshot().status === 'preparing') controller.abort();
  });
  await session.generate('edit', { ...ok, signal: controller.signal, apply: {
    signal: new AbortController().signal, forceLlm: true,
    callLlmForApply: async () => { calls++; return 'after'; },
  } });
  assert.equal(calls, 0);
  assert.equal(session.apply(), false);
  assert.deepEqual(session.getSnapshot().files, before);
});

test('an interrupted stream cannot leave a partial proposal on the screen', async () => {
  const session = createChangeSession(before);
  await session.generate('edit', { callLlm: async ({ onToken }) => {
    onToken('partial'); throw Error('connection lost');
  } });
  assert.equal(session.getSnapshot().status, 'error');
  assert.equal(session.getSnapshot().diff, '');
  assert.equal(session.apply(), false);
  const controller = new AbortController();
  await session.generate('edit', { signal: controller.signal, callLlm: async ({ onToken }) => {
    onToken('another partial'); controller.abort(); return response;
  } });
  assert.equal(session.getSnapshot().status, 'idle');
  assert.equal(session.getSnapshot().error, '');
  assert.equal(session.getSnapshot().diff, '');
  assert.equal(session.apply(), false);
});
