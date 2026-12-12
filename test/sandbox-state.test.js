import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { buildEnvironment, parseDiffPerFile, smartapply } from '../src/index.js';

// Exercise the page's actual handlers without a DOM dependency or provider access.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const script = html.match(/<script type="module"[^>]*>([^]*?)<\/script>/)[1].replace(/^\s*import [^;]+;/gm, '');
const patch = '--- a/hello\n+++ b/hello\n@@ -1 +1 @@\n-old\n+new\n';
async function sandbox(overrides = {}) {
  const elements = new Map(), document = {};
  let key;
  const $ = document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, { value: '', focus() { document.activeElement = this; } });
    return elements.get(id);
  };
  await runInNewContext('(async () => {' + script + '\n})()', {
    document, window: { localStorage: { getItem() {} } }, AbortController,
    getEnv: () => key, setEnv: (_, value) => { key = value; }, completeSignIn: async () => null,
    buildEnvironment, parseDiffPerFile, generateDiff: async () => patch,
    smartapply: (diff, files, options) => smartapply(diff, files, {
      ...options, callLlmForApply() { throw new Error('Unexpected repair'); },
    }),
    ...overrides,
  });
  $('goal').value = 'Change the greeting';
  $('files').value = JSON.stringify({ hello: 'old\n' });
  $('apiKey').value = 'fixture';
  $('useKeyBtn').onclick();
  return { $, document };
}

test('manual account controls explain a blank key and preserve keyboard focus', async () => {
  const { $, document } = await sandbox();
  const field = $('apiKey'), status = $('authStatus');
  assert.equal(document.activeElement, status);
  $('signOutBtn').onclick();
  assert.equal(document.activeElement, status);
  assert.match(status.textContent, /Sign in/);
  field.value = '   ';
  $('useKeyBtn').onclick();
  assert.match(status.textContent, /Paste a key first/);
  assert.equal(document.activeElement, field);
  assert.equal(field.value, '');
  field.value = 'draft';
  field.oninput();
  assert.doesNotMatch(status.textContent, /Paste a key first/);
  field.onkeydown({ key: 'Escape', isComposing: true });
  field.onkeydown({ key: 'Enter', isComposing: true });
  assert.equal(field.value, 'draft');
  assert.equal($('genBtn').disabled, true);
  field.onkeydown({ key: 'Escape' });
  assert.equal(field.value, '');
});

test('Apply uses the displayed diff once, without regenerating or mutating the input', async () => {
  let generations = 0;
  const { $, document } = await sandbox({
    generateDiff: async () => ++generations === 1 ? patch : patch.replace('+new', '+surprise'),
  });
  await $('genBtn').onclick();
  assert.equal($('diffOut').textContent, patch);
  assert.equal($('bothBtn').hidden, true);
  assert.equal($('applyBtn').disabled, false);
  await $('applyBtn').onclick();
  assert.equal($('applyBtn').disabled, true);
  assert.equal(document.activeElement, $('filesOut'));
  assert.deepEqual(JSON.parse($('filesOut').textContent), { hello: 'new\n' });
  assert.deepEqual(JSON.parse($('files').value), { hello: 'old\n' });
  assert.equal(generations, 1);
});

test('an interrupted repair can reuse the review until an input changes', async () => {
  const pending = Promise.withResolvers();
  let signal;
  const { $, document } = await sandbox({
    smartapply: (_, __, options) => { signal = options.signal; return pending.promise; },
  });
  await $('genBtn').onclick();
  const task = $('applyBtn').onclick();
  assert.equal(document.activeElement, $('cancelBtn'));
  $('cancelBtn').onclick();
  assert.equal(signal.aborted, true);
  assert.match($('status').textContent, /billed/);
  assert.equal(document.activeElement, $('status'));
  pending.resolve({ hello: 'late reply' });
  await task;
  assert.equal($('filesOut').textContent, '—');
  assert.equal($('diffOut').textContent, patch);
  assert.equal($('applyBtn').disabled, false);
  $('files').oninput();
  assert.equal($('diffOut').textContent, '—');
  assert.equal($('applyBtn').disabled, true);
  assert.equal($('bothBtn').hidden, false);
});

test('editing or signing out during generation discards the stream and any late reply', async () => {
  for (const field of ['files', 'model', 'goal', 'signOutBtn']) {
    const pending = Promise.withResolvers();
    let opts;
    const { $ } = await sandbox({
      generateDiff: (_, __, options) => { opts = options; return pending.promise; },
    });
    const task = $('bothBtn').onclick();
    opts.onToken('partial');
    assert.equal($('diffOut').textContent, 'partial');
    if (field === 'signOutBtn') $(field).onclick();
    else $(field).oninput();
    assert.equal(opts.signal.aborted, true);
    opts.onToken('late');
    pending.resolve(patch);
    await task;
    assert.equal($('diffOut').textContent, '—');
    assert.equal($('applyBtn').disabled, true);
    assert.equal($('genBtn').disabled, field === 'signOutBtn');
    assert.equal($('filesOut').textContent, '—');
  }
});

test('a truncated generation clears its partial text and allows a new attempt', async () => {
  const { $ } = await sandbox({
    generateDiff: async (_, __, { onToken }) => { onToken('partial'); throw new Error('incomplete'); },
  });
  await $('genBtn').onclick();
  assert.equal($('diffOut').textContent, '—');
  assert.equal($('applyBtn').disabled, true);
  assert.equal($('genBtn').disabled, false);
  assert.match($('status').textContent, /incomplete/);
});
