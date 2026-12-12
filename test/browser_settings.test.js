import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../landing/browser-settings.js', import.meta.url), 'utf8');
function settings(localStorage) {
  let storage;
  const notice = { textContent: '' };
  const window = { get localStorage() {
    if (!localStorage) throw new Error('blocked');
    return localStorage;
  }, addEventListener(name, listen) { if (name === 'storage') storage = listen; } };
  runInNewContext(source, { window, document: { getElementById: () => notice } });
  return { store: window.PatchlingSettings, notice, storage };
}

test('blocked storage keeps this tab usable and forgets the key on sign-out', () => {
  const { store, notice } = settings(null);
  assert.equal(store.getItem('pl_key'), null);
  store.setItem('pl_key', 'temporary');
  assert.equal(store.getItem('pl_key'), 'temporary');
  assert.match(notice.textContent, /reload/);
  store.removeItem('pl_key');
  assert.equal(store.getItem('pl_key'), null);
  assert.match(notice.textContent, /this tab/);
  assert.doesNotMatch(notice.textContent, /temporary/);
});

test('temporary changes give way to a later account change in another tab', () => {
  const db = { getItem: () => 'saved', setItem() { throw new Error('full'); } };
  const { store, storage } = settings(db);
  store.setItem('pl_key', 'recent');
  assert.ok(store.isTemporary('pl_key'));
  storage({ storageArea: {}, key: 'pl_key' });
  storage({ storageArea: db, key: 'model' });
  assert.equal(store.getItem('pl_key'), 'recent');
  storage({ storageArea: db, key: 'pl_key' });
  assert.equal(store.getItem('pl_key'), 'saved');
  store.setItem('model', 'recent');
  storage({ storageArea: db, key: null });
  assert.ok(!store.isTemporary('model'));
});

test('warn if a saved key still exists after signing out of a temporary account', () => {
  const { store, notice } = settings({ getItem: () => 'old' });
  store.setItem('pl_key', 'new');
  store.removeItem('pl_key');
  assert.match(notice.textContent, /could not be cleared/);
  assert.equal(store.getItem('pl_key'), null);
  assert.doesNotMatch(notice.textContent, /old|new/);
});
