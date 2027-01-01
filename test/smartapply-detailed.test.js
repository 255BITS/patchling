import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { smartapply, smartapplyDetailed } from 'patchling';

const cases = JSON.parse(readFileSync(new URL('./fixtures/smartapply-live-cases.json', import.meta.url)));
const patch = (path, hunk) => `--- a/${path}\n+++ b/${path}\n${hunk}`;
const fuzzy = '@@ -1,2 +1,2 @@\n def f():\n-    print("old")\n+    print("new")';

test('a rejected repair stops new model calls but preserves local outcomes', async () => {
  const files = { a: 'moved\n', b: 'moved\n', c: 'old\n' };
  const diff = Object.keys(files).map(path => patch(path, '@@ -1 +1 @@\n-old\n+new')).join('\n');
  for (const status of [401, 402, 403, 400]) {
    const sent = [];
    const result = await smartapplyDetailed(diff, files, {
      concurrency: 1,
      async callLlmForApply(path) {
        sent.push(path);
        throw Object.assign(new Error('provider refusal'), { status });
      },
    });
    assert.deepEqual(sent, status === 400 ? ['a', 'b'] : ['a']);
    assert.deepEqual(result.files, { ...files, c: 'new\n' });
    assert.deepEqual(result.results.map(row => row.status), ['failed', 'failed', 'clean']);
    if (status !== 400) assert.match(result.results[1].error, new RegExp('skipped.*' + status));
  }
});

test('detailed apply keeps each success and reports failures in diff order', async () => {
  const renamed = cases.find(c => c.id === 'hard_renamed_fn');
  const files = Object.freeze({
    'broken.py': 'keep this\n',
    'model.py': "def f():\n    print('old')\n",
    ...renamed.files,
    obsolete: 'bye\n',
    untouched: 'keep\n',
  });
  const diff = [
    patch('broken.py', fuzzy),
    patch('model.py', fuzzy),
    renamed.diff.trimEnd(),
    '--- /dev/null\n+++ b/created\n@@ -0,0 +1 @@\n+hello',
    '--- a/obsolete\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye',
    patch('missing.py', fuzzy),
  ].join('\n');

  const { files: updated, results } = await smartapplyDetailed(diff, files, {
    callLlmForApply: async path => {
      if (path === 'broken.py') throw new Error('provider unavailable');
      assert.equal(path, 'model.py');
      return 'def f():\n    print("new")';
    },
  });
  assert.deepEqual(results, [
    { path: 'broken.py', status: 'failed', error: 'provider unavailable' },
    { path: 'model.py', status: 'llm', error: null },
    { path: 'svc.py', status: 'adapted', error: null },
    { path: 'created', status: 'clean', error: null },
    { path: 'obsolete', status: 'deleted', error: null },
    { path: 'missing.py', status: 'failed', error: 'missing.py: Missing file', code: 'missing_file' },
  ]);
  assert.deepEqual(updated, {
    'broken.py': files['broken.py'],
    'model.py': 'def f():\n    print("new")',
    'svc.py': files['svc.py'].replace('        return None\n', '        raise KeyError(uid)\n'),
    created: 'hello\n',
    untouched: files.untouched,
  });
});

test('an empty diff returns a fresh file map and no outcomes', async () => {
  const files = { a: 'original' };
  const result = await smartapplyDetailed('', files);
  assert.deepEqual(result, { files, results: [] });
  assert.notEqual(result.files, files);
});

test('legacy smartapply still rejects before other files have settled', async () => {
  const diff = [patch('slow', fuzzy), patch('failed', fuzzy)].join('\n');
  const failure = new Error('offline');
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  try {
    await assert.rejects(smartapply(diff, { slow: 'text\n', failed: 'text\n' }, {
      callLlmForApply: async path => {
        if (path === 'slow') return waiting;
        throw failure;
      },
    }), err => err === failure);
  } finally {
    finish('done');
  }
});
