import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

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

test('opening live settings never turns a sample click or Enter into a paid action', () => {
  const { $, document } = ui(), calls = [];
  let key = 'fixture';
  const actions = html.slice(html.indexOf('/* ---------- recorded and live actions'), html.indexOf('/* ---------- scenarios + editors'));
  const handlers = html.slice(html.indexOf('$("run").addEventListener("click"'), html.indexOf('/* ---------- copy-to-clipboard'));
  const render = runInNewContext(actions + handlers + '\nrenderRun', {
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
  const api = runInNewContext(`${block}\n({ loadModels, invalidateModels, setModel })`, {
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
    const choices = await api.loadModels();
    assert.equal(choices[0].id, 'fallback');
    assert.ok(choices.some(m => m.id === 'custom'));
    assert.ok(choices.some(m => m.id === 'filter/choice'));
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
  for (const prefix of ['model', 'filtermodel']) {
    api.$(prefix + 'picker').style.display = 'block';
    api.$(prefix + 'list').innerHTML = 'old-account buttons';
    api.$(prefix + 'count').textContent = 'old count';
  }
  api.setKey('new-key');
  for (const prefix of ['model', 'filtermodel']) {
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
