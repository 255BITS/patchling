import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { applyAnchored } from '../src/index.js';

const html = readFileSync(new URL('../landing/index.html', import.meta.url), 'utf8');
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
function ui() {
  const elements = new Map(), document = {};
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', checked: false, style: {}, classList: { add() {} }, appendChild() {},
      setAttribute(key, value) { this[key] = value; },
      addEventListener(name, handler) { this['on' + name] = handler; },
      focus() { document.activeElement = this; }, scrollIntoView() { this.scrolled = true; } });
    return elements.get(id);
  };
  document.querySelector = $;
  return { $, document };
}

test('manual playground keys can be canceled, corrected and cleared from the keyboard', () => {
  const { $, document } = ui();
  let key;
  const script = html.slice(html.indexOf('function chooseManualKey()'), html.indexOf('function renderAuth()'));
  runInNewContext(script, { $, accountRevision: 0, setKey: value => { key = value; } });
  const input = $('keyinput');
  $('keysave').click = $('keysave').onclick;
  input.value = '  ';
  $('keysave').click();
  assert.equal(input.value, '');
  assert.match($('authstatus').textContent, /Paste a key/);
  assert.equal(document.activeElement, input);
  input.value = 'draft';
  input.oninput();
  assert.equal($('authstatus').textContent, '');
  input.onkeydown({ key: 'Escape', isComposing: true });
  input.onkeydown({ key: 'Enter', isComposing: true });
  assert.equal(input.value, 'draft');
  assert.equal(key, undefined);
  input.onkeydown({ key: 'Escape' });
  assert.equal(input.value, '');
  input.value = ' replacement ';
  input.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.equal(key, 'replacement');
  assert.equal(document.activeElement, $('key-status'));
  $('signout').onclick();
  assert.equal(key, null);
  assert.equal(document.activeElement, input);
});

test('opening live settings never turns a sample click or Enter into a paid action', () => {
  const { $, document } = ui(), calls = [];
  let key = 'fixture';
  const actions = html.slice(html.indexOf('/* ---------- recorded and live actions'), html.indexOf('/* ---------- scenarios + editors'));
  const handlers = html.slice(html.indexOf('$("run").addEventListener("click"'), html.indexOf('/* ---------- boot'));
  const pickerNames = html.slice(html.indexOf('const pickers ='), html.indexOf('function closePicker('));
  const render = runInNewContext(pickerNames + actions + handlers + '\nrenderRun', {
    $, document, running: false, undo: null, scenarioKey: 'sample', files: {},
    SCENARIOS: { sample: { files: {}, goal: 'recorded goal' } },
    getKey: () => key, run: mode => calls.push(mode), clearOutputs() {},
  });
  const enter = { key: 'Enter', preventDefault() {} };
  $('goal').value = 'recorded goal';
  $('realdetails').open = true;
  render();
  $('hero-run').onclick();
  $('goal').onkeydown(enter);
  $('run').onclick();
  assert.deepEqual(calls, ['demo', 'demo', 'demo']);
  $('goal').value = 'my edit';
  $('goal').oninput();
  assert.equal($('run').disabled, true);
  $('hero-run').onclick();
  assert.equal($('playground').scrolled, true);
  $('goal').onkeydown(enter);
  assert.equal(document.activeElement, $('runlive'));
  assert.equal(calls.length, 3);
  $('runlive').onclick();
  assert.equal(calls[3], 'real');
  key = '';
  render();
  $('goal').onkeydown(enter);
  assert.equal(document.activeElement, $('keyinput'));
  assert.equal($('runlive').disabled, true);
  assert.equal(calls.length, 4);
});

function playground() {
  const elements = ui(), { $ } = elements;
  const registered = deferred();
  const navigations = [], warnings = [];
  const sample = { goal: 'recorded goal', files: { a: 'original' } };
  const context = {
    ...elements, running: false, undo: null, scenarioKey: 'first', files: { ...sample.files }, drafts: new Map(),
    SCENARIOS: { first: sample, second: sample }, activeRun: 1, accountRevision: 0, pageSettings: {},
    isCurrentRun: id => id === context.activeRun, getKey: () => '', clearOutputs() {},
    renderEditors() {}, renderPreview() {}, confirm: message => { warnings.push(message); return false; },
    location: { protocol: 'https:', assign: url => navigations.push(url) },
    REDIRECT_URI: 'https://local.test', REFERRAL_CODE: 'test',
    clientId: () => registered.promise, beginSignIn: async () => 'https://local.test/authorize?state=fixture',
  };
  $('goal').value = sample.goal;
  const section = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
  runInNewContext([
    section('let signInAttempt = 0', 'function renderAuth()'),
    section('const pickers =', 'function closePicker('),
    section('function atSample(', 'function renderScenarios('),
    section('function restore(snapshot', 'function showStopped('),
    section('$("goal").addEventListener("input"', '/* ---------- boot'),
  ].join('\n'), context);
  return { context, $, registered, navigations, warnings };
}

test('empty goals do not prompt for credentials, and Undo keeps the newest typed goal', () => {
  const { $, context } = playground();
  const goal = $('goal');
  goal.focus();
  goal.value = ' ';
  goal.oninput();
  goal.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.equal(context.document.activeElement, goal);
  assert.equal(goal['aria-invalid'], 'true');
  assert.match($('runhint').textContent, /Describe the change/);
  assert.ok(!$('realdetails').open);
  $('restore').onclick();
  assert.equal(goal.value, 'recorded goal');
  $('undo').onclick();
  assert.equal(goal.value, ' ');

  context.undo = { goal: 'original request', files: { a: 'original' } };
  context.files = { a: 'updated' };
  goal.value = 'another idea';
  goal.oninput();
  $('undo').onclick();
  assert.equal(goal.value, 'another idea');
  assert.equal(goal['aria-invalid'], 'false');
  assert.equal(context.files.a, 'original');
  assert.equal(context.document.activeElement, goal);
});

test('sign-in distinguishes a visited sample from a draft or a restorable edit', async () => {
  const { $, context, registered, navigations, warnings } = playground();
  registered.resolve('client');
  const sample = context.SCENARIOS.second;
  context.drafts.set('second', { ...sample, goal: 'another idea' });
  await $('signin').onclick();
  context.drafts.set('second', { ...sample, undo: { goal: 'important', files: {} } });
  await $('signin').onclick();
  assert.equal(warnings.length, 2);
  assert.equal(navigations.length, 0);
  context.drafts.set('second', sample);
  await $('signin').onclick();
  assert.equal(warnings.length, 2);
  assert.equal(navigations.length, 1);
});

test('switching to a manual key cancels a redirect before saving', async () => {
  const { $, registered, navigations } = playground();
  const done = $('signin').onclick();
  $('keyinput').value = 'draft';
  $('keyinput').oninput();
  assert.equal($('signin').disabled, false);
  registered.resolve('client');
  await done;
  assert.deepEqual(navigations, []);
  assert.equal($('authstatus').textContent, '');
  assert.equal($('keyinput').value, 'draft');
});

test('registration cannot navigate away after a new edit or override a newer account', async () => {
  for (const action of ['edit', 'switch', 'request', 'account']) {
    const { $, context, registered, navigations } = playground();
    const done = $('signin').onclick();
    assert.equal($('signin').disabled, true);
    if (action === 'edit') $('goal').value = 'updated';
    if (action === 'switch') context.files = { ...context.files };
    if (action === 'request') context.activeRun++;
    if (action === 'account') {
      context.accountRevision++;
      $('authstatus').textContent = 'New account';
      registered.resolve(Promise.reject(new Error('Old registration failed')));
    } else registered.resolve('client');
    await done;
    assert.equal($('signin').disabled, false);
    assert.deepEqual(navigations, []);
    if (action === 'account') assert.equal($('authstatus').textContent, 'New account');
    else assert.match($('authstatus').textContent, /Sign-in stopped/);
  }
});

function runHarness(mode) {
  const elements = ui(), filtering = deferred(), generation = deferred(), genEntered = deferred();
  const requests = [];
  const context = {
    ...elements, running: false, undo: null, controller: new AbortController(), atSample: () => true, clearOutputs() {}, focusStop() {},
    scenarioKey: 'sample', SCENARIOS: { sample: { files: { a: 'original' }, goal: 'recorded goal', reveal: 'recorded explanation' } },
    files: { a: 'original' }, FILTER_MODEL: 'classifier', MODEL: 'initial-diff', APPLY_MODEL: 'initial-apply',
    beginRun: () => 1, isCurrentRun: () => true, priceOf: () => null, renderRun() {},
    renderEditors() {}, renderPreview() {}, getKey: () => 'test-key',
    collectDecisions: async () => { await filtering.promise; return []; },
    makeFakeCallLlm: () => async () => {}, makeFakeApply: () => async () => {},
    callLlm: async () => {},
    callLlmForApply: (_path, _original, _patch, _model, opts) => { requests.push(['strict-apply', opts.callLlm]); },
    generateDiff: async (_env, _goal, opts) => { requests.push(['generate', opts]); genEntered.resolve(); await generation.promise; return 'diff'; },
    smartapply: async (_diff, _files, opts) => { requests.push(['apply', opts]); return { a: 'updated' }; },
    buildEnvironment: (files) => files, filesForDiff: (files) => files,
    renderDiff() {}, parseDiffPerFile: () => [['a', 'diff']],
    fileCard: () => ({ ...elements.$('card'), querySelector: elements.$ }),
    renderVerdict: (...args) => { requests.push(['verdict', args[6]]); },
    formatClassifierCost: () => '', setBadge() {}, resultMsg(message) { throw new Error(message); },
  };
  elements.$('goal').value = 'custom goal'; elements.$('filteron').checked = true;
  const runBody = html.match(/async function run\(runMode\) \{[^]*?\n\}/)[0];
  const api = runInNewContext(`${runBody}\n({ run })`, context);
  return { context, elements, api, filtering, generation, genEntered, requests };
}

for (const mode of ['real', 'demo']) {
  test(`${mode} run keeps its original mode and models across filtering/generation`, async () => {
    const h = runHarness(mode), pending = h.api.run(mode);
    await h.api.run(mode === 'real' ? 'demo' : 'real');
    assert.equal(h.context.running, mode);
    h.context.MODEL = 'later-diff'; h.context.APPLY_MODEL = 'later-apply';
    h.filtering.resolve(); await h.genEntered.promise;
    h.generation.resolve(); await pending;
    const gen = h.requests.find(([kind]) => kind === 'generate')[1];
    const apply = h.requests.find(([kind]) => kind === 'apply')[1];
    assert.equal(gen.signal, h.context.controller.signal);
    assert.equal(apply.signal, gen.signal);
    assert.equal(h.requests.filter(([kind]) => kind === 'generate').length, 1);
    if (mode === 'real') {
      assert.equal(gen.apiKey, 'test-key'); assert.equal(gen.model, 'initial-diff');
      assert.equal(apply.apiKey, 'test-key'); assert.equal(apply.model, 'initial-apply');
      assert.equal(gen.callLlm, h.context.callLlm);
      apply.callLlmForApply('a', 'original', 'diff', 'initial-apply', {});
      assert.equal(h.requests.find(([kind]) => kind === 'strict-apply')[1], h.context.callLlm);
    } else {
      assert.equal(typeof gen.callLlm, 'function'); assert.equal(typeof apply.callLlmForApply, 'function');
      assert.equal(gen.apiKey, undefined); assert.equal(apply.apiKey, undefined);
    }
    assert.equal(h.requests.find(([kind]) => kind === 'verdict')[1], mode);
    assert.equal(h.context.files.a, 'updated');
  });
}

function picker(fetch) {
  const elements = ui(); let key = '';
  const block = html.slice(html.indexOf('let allModels ='), html.indexOf('function modelButton'));
  const api = runInNewContext(`${block}\n({ loadModels, invalidateModels, setModel, setRepairModel })`, {
    ...elements, DEFAULT_MODEL: 'fallback', MODEL: 'fallback', APPLY_MODEL: 'fallback', FILTER_MODEL: 'filter/choice',
    pageSettings: { setItem() {} }, getKey: () => key, renderFilterModelRow() {}, fetch,
  });
  return { ...api, ...elements, setKey: (value) => { key = value; api.invalidateModels(); } };
}
const catalog = (id) => ({ ok: true, json: async () => ({ data: [{ id }] }) });

test('picker lists available text models once and shows only complete USD prices per million tokens', async () => {
  const pricing = { prompt: 0.1, completion: 0.2, currency: 'USD', unit: 'per_million_tokens' };
  const data = [
    null, { id: '  ' }, { id: 'off', available: false },
    { id: 'voice', architecture: { input_modalities: ['audio'] } },
    { id: 'image', architecture: { output_modalities: ['image'] } },
    { id: 'invalid', architecture: { output_modalities: 'text' } },
    { id: ' fallback ', pricing }, { id: 'fallback', pricing: { ...pricing, prompt: 99 } },
    { id: 'partial', pricing: { ...pricing, completion: null } },
    { id: 'pounds', pricing: { ...pricing, currency: 'GBP' } },
    { id: 'tokens', pricing: { ...pricing, unit: 'per_token' } },
  ];
  const api = picker(async () => ({ ok: true, json: async () => ({ data }) }));
  api.setModel('my/custom-model');
  const models = await api.loadModels();
  assert.deepEqual(Array.from(models, m => m.id), ['fallback', 'partial', 'pounds', 'tokens']);
  assert.ok(models.slice(1).every(m => m.prompt == null));
  assert.equal(api.$('repairprice').textContent, '$0.10 in / $0.20 out per 1M tokens');
  assert.match(api.$('modelprice').textContent, /Unlisted/);
  api.setModel('pounds');
  assert.match(api.$('modelprice').textContent, /unavailable/);
});

for (const failure of ['offline', 'http', 'empty']) {
  test(`catalog recovers on the next request after ${failure}`, async () => {
    let requests = 0;
    const api = picker(async () => {
      requests += 1;
      if (requests > 1) return catalog('recovered');
      if (failure === 'offline') throw new Error('offline');
      if (failure === 'http') return { ok: false };
      return { ok: true, json: async () => ({ data: [] }) };
    });
    api.setModel('custom');
    api.setRepairModel('repair/custom');
    assert.equal(api.$('modelname').textContent, 'custom');
    assert.equal(api.$('repairname').textContent, 'repair/custom');
    const choices = await api.loadModels();
    assert.equal(choices[0].id, 'fallback');
    assert.ok(choices.some(m => m.id === 'custom'));
    assert.ok(choices.some(m => m.id === 'filter/choice'));
    assert.ok(choices.some(m => m.id === 'repair/custom'));
    assert.ok(choices.every(m => m.prompt == null));
    assert.equal((await api.loadModels())[0].id, 'recovered');
    await api.loadModels(); assert.equal(requests, 2);
  });
}

test('concurrent opens share a request, and a late old-account result cannot replace a new one', async () => {
  const first = deferred(); let requests = 0;
  const api = picker(async () => { requests += 1; return requests === 1 ? first.promise : catalog('new-account'); });
  const old = api.loadModels(), duplicate = api.loadModels();
  assert.equal(requests, 1);
  for (const prefix of ['model', 'repair', 'filtermodel']) {
    api.$(prefix + 'picker').style.display = 'block';
    api.$(prefix + 'list').innerHTML = 'old-account buttons';
    api.$(prefix + 'count').textContent = 'old count';
  }
  api.setKey('new-key');
  for (const prefix of ['model', 'repair', 'filtermodel']) {
    assert.equal(api.$(prefix + 'picker').style.display, 'none');
    assert.equal(api.$(prefix + 'change')['aria-expanded'], 'false');
    assert.equal(api.$(prefix + 'list').innerHTML, '');
    assert.equal(api.$(prefix + 'count').textContent, '');
  }
  assert.equal((await api.loadModels())[0].id, 'new-account');
  first.resolve(catalog('old-account')); await Promise.all([old, duplicate]);
  assert.equal((await api.loadModels())[0].id, 'new-account');
  assert.equal(requests, 2);
});

test('the nanoodle diff on the page wires a new speech node to the workflow', () => {
  const diff = html.match(/<pre id="noodle-diff"[^>]*><code>([^]*?)<\/code>/)[1]
    .replace(/<\/?ins>/g, '').replaceAll('&lt;', '<') + '\n';
  const before = 'node n1 text\nn1.text = "A door in the sea."\nnode n2 llm\nn2.prompt <- n1.text\n';
  assert.deepEqual(applyAnchored(diff, { 'noodle-graph.txt': before }),
    { 'noodle-graph.txt': before + 'node n3 tts\nn3.prompt <- n2.text\n' });
});
