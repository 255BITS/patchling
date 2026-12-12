import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginSignIn, completeSignIn, registerClient } from '../src/oauth.js';
import { getEnv, setEnv } from '../src/env.js';

const key = 'PATCHLING_LLM_API_KEY';
function tab(t) {
  const storage = new Map();
  const location = new URL('https://example.test/editor#preview');
  globalThis.window = {
    location,
    sessionStorage: {
      getItem: name => storage.get(name),
      setItem: (name, value) => storage.set(name, value),
      removeItem: name => storage.delete(name),
    },
    history: { replaceState(_state, _title, url) { location.href = url; } },
  };
  t.after(() => { delete globalThis.window; setEnv(key, undefined); });
  return async () => {
    const url = new URL(await beginSignIn({ clientId: 'demo', redirect: false }));
    assert.ok(url.searchParams.get('code_challenge'));
    location.href = 'https://example.test/editor?view=files&code=sample&state=' + url.searchParams.get('state');
    return location;
  };
}

test('blocked session storage allows ordinary visits and clears unusable callback URLs', async t => {
  tab(t);
  Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('Storage blocked'); } });
  assert.equal(await completeSignIn(), null);
  await assert.rejects(beginSignIn({ clientId: 'demo', redirect: false }), /session storage/);
  window.location.search = '?view=files&code=sample&state=stale';
  await assert.rejects(completeSignIn({ fetchImpl: assert.fail }), /session storage/);
  assert.equal(window.location.href, 'https://example.test/editor?view=files#preview');
});

test('declined or incomplete sign-in leaves the current credential intact and permits a fresh attempt', async t => {
  const redirect = tab(t);
  setEnv(key, 'existing');
  const location = await redirect();
  location.searchParams.delete('code');
  location.searchParams.set('error', 'access_denied');
  await assert.rejects(completeSignIn({ fetchImpl: assert.fail }), /canceled/);
  assert.equal(location.href, 'https://example.test/editor?view=files#preview');
  assert.equal(await completeSignIn({ fetchImpl: assert.fail }), null);
  assert.equal(getEnv(key), 'existing');
  for (const access_token of [undefined, '', '  ', 7]) {
    await redirect();
    await assert.rejects(completeSignIn({ fetchImpl: async () => Response.json({ access_token }) }), /access token/);
    assert.equal(getEnv(key), 'existing');
  }
  await redirect();
  await assert.rejects(completeSignIn({ fetchImpl: async () => new Response('', { status: 401 }) }), /401/);
  assert.equal(getEnv(key), 'existing');
  assert.equal(location.search, '?view=files');
  await redirect();
  const token = await completeSignIn({ fetchImpl: async () => Response.json({ access_token: 'new' }) });
  assert.equal(token, 'new');
  assert.equal(getEnv(key), token);
});

test('a stale or duplicated redirect cannot supersede a newer sign-in', async t => {
  const redirect = tab(t);
  const location = await redirect();
  const search = location.search;
  await assert.rejects(completeSignIn({ search: '?code=bad&state=old', fetchImpl: assert.fail }), /mismatch/);
  let finish;
  const first = completeSignIn({ search, fetchImpl: () => new Promise(resolve => { finish = resolve; }) });
  await assert.rejects(completeSignIn({ search, fetchImpl: assert.fail }), /expired/);
  await redirect();
  await completeSignIn({ fetchImpl: async () => Response.json({ access_token: 'current' }) });
  finish(Response.json({ access_token: 'obsolete' }));
  await assert.rejects(first, /newer sign-in/);
  assert.equal(getEnv(key), 'current');
});

test('a key selected during token exchange survives the old callback', async t => {
  const redirect = tab(t);
  await redirect();
  let finish;
  const pending = completeSignIn({ fetchImpl: () => new Promise(resolve => { finish = resolve; }) });
  setEnv(key, 'manual');
  finish(Response.json({ access_token: 'stale' }));
  await assert.rejects(pending, /account changed/);
  assert.equal(getEnv(key), 'manual');
});

test('signing out with an exchange pending still wins when the key returns to its original value', async t => {
  const redirect = tab(t);
  await redirect();
  let finish;
  const pending = completeSignIn({ fetchImpl: () => new Promise(resolve => { finish = resolve; }) });
  setEnv(key, 'manual');
  setEnv(key, undefined);
  finish(Response.json({ access_token: 'stale' }));
  await assert.rejects(pending, /account changed/);
  assert.equal(getEnv(key), undefined);
});

test('registration must supply a usable client ID', async () => {
  await assert.rejects(registerClient({ fetchImpl: async () => Response.json({}) }), /client ID/);
});
