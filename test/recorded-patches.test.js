/** The front pages must not claim more than the offline functions do. No request is ever sent. */
import { beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyAnchored, setEnv, smartapply, smartapplyDetailed } from '../src/index.js';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const offline = { apiKey: '' };
let requests;

beforeEach(t => {
  requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('Unexpected request'); });
  setEnv('PATCHLING_LLM_API_KEY', 'configured');
});
afterEach(() => {
  setEnv('PATCHLING_LLM_API_KEY', undefined);
  assert.equal(requests, 0);
});

test('an empty key keeps smartapply local even if a key is configured', async () => {
  const files = { 'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'old\n' };
  const before = structuredClone(files);
  const good = '--- a/a.txt\n+++ b/a.txt\n@@ -70,9 +70,9 @@\n ONE\n-two\n+2\n three\n';
  const bad = '--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-something else\n+new\n';
  assert.deepEqual(await smartapply(good, files, offline), { ...files, 'a.txt': 'one\n2\nthree\n' });
  await assert.rejects(smartapply(good + bad, files, offline), /PATCHLING_LLM_API_KEY/);
  const { files: updated, results } = await smartapplyDetailed(good + bad, files, offline);
  assert.deepEqual(updated, { 'a.txt': 'one\n2\nthree\n', 'b.txt': 'old\n' });
  assert.deepEqual(results.map(({ path, status }) => [path, status]), [['a.txt', 'adapted'], ['b.txt', 'failed']]);
  assert.deepEqual(files, before);
});

test('the front pages warn that smartapply can edit another function', async () => {
  const page = read('docs/alternatives.md');
  const section = page.slice(page.indexOf('## Context from another function'), page.indexOf('## Patchling on the recorded'));
  const [, source] = section.match(/```python\n(.*?)```/s), [, diff] = section.match(/```diff\n(.*?)```/s);
  const files = { 'billing.py': source };
  assert.throws(() => applyAnchored(diff, files), { code: 'ambiguous' });
  const refused = await smartapplyDetailed(diff, files, offline);
  assert.equal(refused.results[0].status, 'failed');
  assert.deepEqual(refused.files, files);
  // The file does not show that this context belongs elsewhere.
  const unknown = diff.replace('def charge(', 'def pay(');
  const { files: updated, results: [{ status }] } = await smartapplyDetailed(unknown, files, offline);
  assert.equal(status, 'adapted');
  assert.equal(updated['billing.py'], source.replace('enabled = True', 'enabled = False'));
  for (const path of ['README.md', 'landing/index.html', 'landing/llms.txt']) assert.match(read(path), /another function/, path);
});

test('the front pages claim no more than the recorded patches show', async () => {
  const corpus = JSON.parse(read('benchmark/rescued/corpus.json'));
  assert.equal(corpus.length, 200);
  const sorted = files => Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1));
  const count = async (apply, cases = corpus) => {
    const total = { exact: 0, wrong: 0, refused: 0 };
    for (const { patch, original, expected } of cases) {
      let files;
      try { files = await apply(patch, original); } catch { total.refused++; continue; }
      total[JSON.stringify(sorted(files)) === JSON.stringify(sorted(expected)) ? 'exact' : 'wrong']++;
    }
    return total;
  };
  const local = (patch, files) => smartapply(patch, files, offline);
  const smart = await count(local);
  const archived = await count(local, corpus.filter(({ id }) => !id.startsWith('generated-')));
  const anchored = await count(applyAnchored);
  assert.deepEqual([smart.wrong, anchored.wrong], [0, 0]);

  const claims = [
    [smart, 'README.md', /applied (\d+) of 200 recorded model patches exactly/],
    [anchored, 'README.md', /`applyAnchored` applied (\d+) and refused/],
    [smart, 'docs/alternatives.md', /`smartapply` with an empty key \| (\d+) \| 0 \|/],
    [anchored, 'docs/alternatives.md', /`applyAnchored` \| (\d+) \| 0 \|/],
    [archived, 'docs/alternatives.md', /27 exact against (\d+)/],
    [smart, 'landing/index.html', /applied (\d+) of 200 recorded model patches exactly/],
    [smart, 'landing/llms.txt', /applied (\d+) of 200 recorded model patches exactly/],
  ];
  for (const [total, page, pattern] of claims) {
    const claim = Number(read(page).match(pattern)?.[1]);
    assert.ok(claim <= total.exact, `${page} says ${claim}. This source applies ${total.exact}.`);
  }
});
