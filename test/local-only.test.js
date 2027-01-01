/** localOnly never asks a model, whatever client or key is there. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SmartApplyError, setEnv, smartapply, smartapplyDetailed, transform } from '../src/index.js';
import contract from './fixtures/executor-contract.json' with { type: 'json' };

const files = { 'a.py': 'one = 1\ntwo = 2\n', 'b.py': 'x = 1\ny = 0\nx = 1\n' };
const edit = (path, old, now) => `--- a/${path}\n+++ b/${path}\n@@ -9,1 +9,1 @@\n-${old}\n+${now}\n`;
const fits = edit('a.py', 'one = 1', 'one = 9');
const stale = edit('a.py', 'three = 3', 'three = 9'), twice = edit('b.py', 'x = 1', 'x = 9');

test('localOnly refuses what needs a model and makes no request', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('a request'));
  setEnv('PATCHLING_LLM_API_KEY', 'a configured key');
  t.after(() => setEnv('PATCHLING_LLM_API_KEY', undefined));
  for (const client of [{}, { apiKey: 'key', callLlmForApply: () => assert.fail('a request') }]) {
    const options = { ...client, localOnly: true };
    assert.deepEqual(await smartapply(fits, files, options), { ...files, 'a.py': 'one = 9\ntwo = 2\n' });
    for (const anchoredContext of [false, true]) {
      await assert.rejects(smartapply(stale, files, { ...options, anchoredContext }), error => error instanceof SmartApplyError
        && error.code === 'no_match' && error.path === 'a.py' && /hunk 1 in "a\.py" without a model/.test(error.message));
      await assert.rejects(smartapply(twice, files, { ...options, anchoredContext }), { code: 'ambiguous', path: 'b.py' });
    }
    const { files: after, results } = await smartapplyDetailed(fits + twice, files, options);
    assert.deepEqual(after, { ...files, 'a.py': 'one = 9\ntwo = 2\n' });
    assert.deepEqual(results.map(({ path, status, code }) => [path, status, code]), [['a.py', 'clean', undefined], ['b.py', 'failed', 'ambiguous']]);
  }
});

test('localOnly does not edit a place that the label after @@ rules out', async () => {
  const source = { f: 'one\nx = 1\nclass A:\ny = 2\n' };
  await assert.rejects(smartapply('--- a/f\n+++ b/f\n@@ class A:\n-x = 1\n+x = 9\n', source, { localOnly: true }), { code: 'no_match', path: 'f' });
});

test('localOnly and forceLlm exclude each other', async () => {
  await assert.rejects(smartapply(fits, files, { localOnly: true, forceLlm: true }), TypeError);
});

test('transform can generate with a model and apply without one', async () => {
  const replies = [stale, fits];
  const result = await transform(files, 'edit', {
    verify: after => after['a.py'].startsWith('one = 9'),
    generate: { callLlm: async () => ({ choices: [{ message: { content: '```diff\n' + replies.shift() + '```' } }] }) },
    apply: { localOnly: true, callLlmForApply: () => assert.fail('a request') },
  });
  assert.ok(result.verified);
  assert.match(result.log[0].error, /without a model/);
});

const header = '--- a/f.js\n+++ b/f.js\n';
for (const [name, original, diff, expected] of [
  ['an insertion below a row that changed is refused', 'class A {\n  die() {\n    this.dead = true;\n  }\n}\n', `${header}@@ -3,3 +3,4 @@\n     this.dead = true;\n   }; // end\n+  hop() {}\n }\n`, 'no_match'],
  ['an insertion above a row that did not change is placed', 'let speed = 1;\nlet lives = 3;\nfunction jump() {\n  hero.y -= 2;\n}\n', `${header}@@ -2,3 +2,4 @@\n let lives = 4; // three\n+let score = 0;\n function jump() {\n   hero.y -= 2;\n`,
    'let speed = 1;\nlet lives = 3;\nlet score = 0;\nfunction jump() {\n  hero.y -= 2;\n}\n'],
  ['a top-level edit below the function in its context is placed', 'fn f() {\n    g();\n}\n// one\n// two\n// three\n// four\n// five\n// six\n// seven\n// eight\n// nine\n// ten\n// old\n', `${header}@@ -2,4 +2,4 @@\n     g();\n }\n \n-// old\n+// new\n`,
    'fn f() {\n    g();\n}\n// one\n// two\n// three\n// four\n// five\n// six\n// seven\n// eight\n// nine\n// ten\n// new\n'],
  ['numbered hunks out of order are refused', 'x\na\ny\nx\na\ny\nx\na\ny\n', `${header}@@ -4,3 +4,3 @@\n x\n-a\n+b\n y\n@@ -1,3 +1,3 @@\n x\n-a\n+c\n y\n`, 'no_match'],
  ['a hunk in a fence below a path is applied', 'a\n', '`f.js`\n```diff\n@@ -1 +1 @@\n-a\n+b\n```\n', 'b\n'],
  ['a hunk without a path is refused', 'a\n', '```diff\n@@ -1 +1 @@\n-a\n+b\n```\n', 'invalid_patch'],
  ['a CRLF file gets CRLF rows from a Git patch with LF', 'a\r\nb\r\n', `diff --git a/f.js b/f.js\nindex 1234567..89abcde 100644\n${header}@@ -1,2 +1,3 @@\n a\n+added\n b\n`, 'a\r\nadded\r\nb\r\n'],
]) test(`smartapply, local only: ${name}`, async () => {
  const run = smartapply(diff, { 'f.js': original }, { localOnly: true });
  if (/^[a-z_]+$/.test(expected)) await assert.rejects(run, { code: expected });
  else assert.deepEqual(await run, { 'f.js': expected });
});

// A path above a hunk, edits beside a patch, line endings and blank rows past the end of the file
const shared = ({ rule, strict }) => strict && (['P18', 'P19', 'P20'].includes(rule) || (rule === 'M9' && strict.files));
for (const { id, rule, original, diff, strict } of contract.cases.filter(shared)) {
  test(`smartapply, local only: ${rule} / ${id}`, async () => {
    const run = smartapply(diff, original, { localOnly: true });
    if (strict.refused) await assert.rejects(run, SmartApplyError);
    else assert.deepEqual(await run, strict.files);
  });
}

test('smartapply reads an edit in a plain fence and ignores test output below a patch', async () => {
  const source = { 'f.js': 'a\n', 'g.js': 'a\n' }, hunk = '@@ -1 +1 @@\n-a\n+x\n';
  const named = file => `--- a/${file}\n+++ b/${file}\n${hunk}`;
  for (const reply of [
    `In \`g.js\`:\n\`\`\`\n${hunk}\`\`\`\n`, `Changes to \`g.js\`:\n\`\`\`js\n${named('g.js')}\`\`\`\n`,
    `\`\`\`diff\n${named('g.js')}\`\`\`\n\nThe test printed:\n\n\`\`\`\n- Expected\n+ Received\n\`\`\`\n`,
  ]) assert.deepEqual(await smartapply(reply, source, { localOnly: true }), { ...source, 'g.js': 'x\n' });
});
