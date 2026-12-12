// Exercise the public entries with a real React root and a browser-like DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { act, createElement, StrictMode } from 'react';

const window = new Window();
Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement,
  customElements: window.customElements, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
await import('patchling/element');
const { createRoot } = await import('react-dom/client');
const { usePatchling } = await import('patchling/react');

const before = { 'note.txt': 'old\n', 'gone.txt': 'gone\n' };
const diff = [
  '--- a/note.txt', '+++ b/note.txt', '@@ -1 +1 @@', '-old', '+<b>new</b>',
  '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone',
  '--- /dev/null', '+++ b/added.txt', '@@ -0,0 +1 @@', '+added',
].join('\n');
const after = { 'note.txt': '<b>new</b>\n', 'added.txt': 'added\n' };
const answer = { choices: [{ message: { content: '\x60\x60\x60diff\n' + diff + '\n\x60\x60\x60' } }] };

test('describe-change streams inert text, reviews three file operations and emits only approved changes and undo', async () => {
  const editor = document.createElement('describe-change');
  const result = Promise.withResolvers();
  editor.options = { callLlm: ({ onToken }) => { onToken('<b>partial</b>'); return result.promise; } };
  editor.goal = 'edit';
  editor.files = before;
  const events = [];
  document.body.addEventListener('patchling-change', event => events.push(event.detail));
  document.body.append(editor);
  const ui = editor.shadowRoot;
  ui.querySelector('button[type=submit]').click();
  assert.equal(ui.querySelector('pre').textContent, '<b>partial</b>');
  assert.equal(ui.querySelector('pre[role="group"]').getAttribute('aria-label'), 'Generated diff');
  assert.equal(ui.querySelector('b'), null);
  assert.equal(ui.querySelector('#apply').hidden, true);
  result.resolve(answer);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.querySelector('#apply').hidden, false);
  assert.deepEqual([...ui.querySelectorAll('summary')].map(el => el.textContent), [
    'Modify note.txt', 'Delete gone.txt', 'Create added.txt',
  ]);
  assert.equal(ui.querySelector('details pre').textContent, after['note.txt']);
  assert.equal(ui.querySelector('details pre[role="group"]').getAttribute('aria-label'), 'Proposed contents');
  assert.equal(ui.querySelector('b'), null);
  assert.deepEqual(editor.files, before);
  assert.deepEqual(events, []);
  ui.querySelector('#apply').click();
  assert.deepEqual(editor.files, after);
  ui.querySelector('#undo').click();
  assert.deepEqual(editor.files, before);
  assert.deepEqual(events, [{ action: 'apply', files: after }, { action: 'undo', files: before }]);
  editor.remove();
});

test('keyboard generation leads to Stop, review and the result without taking focus from another field', async () => {
  const editor = document.createElement('describe-change');
  editor.files = before;
  editor.goal = 'edit';
  let response = Promise.withResolvers();
  editor.options = { callLlm: () => response.promise };
  document.body.append(editor);
  const ui = editor.shadowRoot;
  const button = id => ui.getElementById(id);
  const press = id => { button(id).focus(); button(id).click(); };
  try {
    press('generate');
    assert.equal(ui.activeElement, button('discard'));
    assert.equal(ui.activeElement.textContent, 'Stop');
    press('discard');
    assert.equal(ui.activeElement, button('generate'));
    response.resolve(answer);
    response = Promise.withResolvers();
    press('generate');
    response.resolve(answer);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.activeElement, button('status'));
    assert.match(ui.activeElement.textContent, /Review/);
    press('apply');
    assert.equal(ui.activeElement, button('status'));
    assert.match(ui.activeElement.textContent, /applied/);
    press('undo');
    assert.equal(ui.activeElement, button('status'));
    assert.match(ui.activeElement.textContent, /undone/);
    response = Promise.withResolvers();
    press('generate');
    button('goal').focus();
    response.resolve(answer);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.activeElement, button('goal'));
  } finally {
    editor.remove();
  }
});

test('removing the element discards an outstanding generation across reconnection', async () => {
  const editor = document.createElement('describe-change');
  const result = Promise.withResolvers();
  editor.options = { callLlm: () => result.promise };
  editor.files = before;
  editor.goal = 'edit';
  document.body.append(editor);
  editor.shadowRoot.querySelector('button[type=submit]').click();
  editor.remove();
  document.body.append(editor);
  result.resolve(answer);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.shadowRoot.querySelector('#apply').hidden, true);
  assert.deepEqual(editor.files, before);
  editor.remove();
});

test('usePatchling renders the stream and preview, then applies, undoes and handles a manual edit', async () => {
  const response = Promise.withResolvers();
  const root = createRoot(document.createElement('div'));
  let editor;
  function App() {
    editor = usePatchling(before, { callLlm: ({ onToken }) => {
      onToken('partial'); return response.promise;
    } });
    return createElement('pre', null, editor.diff);
  }
  await act(() => root.render(createElement(StrictMode, null, createElement(App))));
  let pending;
  await act(() => { pending = editor.generate('edit'); });
  assert.equal(editor.diff, 'partial');
  assert.equal(editor.apply(), false);
  await act(async () => { response.resolve(answer); await pending; });
  assert.equal(editor.status, 'review');
  assert.deepEqual(editor.files, before);
  assert.deepEqual(editor.proposedFiles, after);
  await act(() => { editor.apply(); });
  assert.deepEqual(editor.files, after);
  await act(() => { editor.undo(); });
  assert.deepEqual(editor.files, before);
  await act(() => editor.generate('edit'));
  await act(() => { editor.setFiles({ 'manual.txt': 'keep' }); });
  assert.equal(editor.apply(), false);
  assert.deepEqual(editor.files, { 'manual.txt': 'keep' });
  await act(() => root.unmount());
});

test('account switches cancel work, clear a review and keep the committed files', async () => {
  const editor = document.createElement('describe-change');
  editor.files = before;
  document.body.append(editor);
  const ui = editor.shadowRoot;
  const submit = ui.querySelector('button[type=submit]');
  editor.goal = '   ';
  assert.equal(submit.disabled, true);
  editor.goal = 'edit';
  let signal;
  editor.options = { apiKey: 'fixture', callLlm: req => {
    signal = req.signal;
    req.onToken('start');
    return new Promise(() => {});
  } };
  submit.click();
  assert.equal(ui.querySelector('#discard').textContent, 'Stop');
  editor.options = { apiKey: 'next', callLlm: async () => answer };
  assert.equal(signal.aborted, true);
  assert.equal(ui.querySelector('pre').textContent, '');
  assert.equal(submit.disabled, false);
  submit.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.querySelector('#apply').hidden, false);
  editor.goal = editor.goal;
  assert.equal(ui.querySelector('#apply').hidden, false);
  editor.options = {};
  assert.equal(ui.querySelector('#apply').hidden, true);
  assert.deepEqual(editor.files, before);
  editor.remove();
});
