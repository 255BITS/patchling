import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDiff, applyPatchToFile, parseDiffPerFile, smartapply, smartapplyDetailed, SmartApplyError } from '../src/index.js';

const remove = '--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n';
const create = '--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+new\n';
const update = '--- a/g\n+++ b/g\n@@ -1 +1 @@\n-one\n+two\n';
const offline = { callLlmForApply: () => assert.fail('unexpected model repair') };

for (const [name, original, patch] of [
  ['partial delete', 'old\nlocal\n', remove],
  ['stale delete', 'current\n', remove],
  ['stale delete from an empty file', '', remove],
  ['changed quotes', "print('old')\n", remove.replace('-old', '-print("old")')],
  ['hunkless delete with extra markers', 'local\n', '--- a/f\n+++ /dev/null\n++ /dev/null\n'],
  ['metadata-only delete of populated file', 'local\n', 'diff --git a/f b/f\ndeleted file mode 100644\nindex e69de29..0000000\n'],
  ['creation over populated file', 'local\n', create],
  ['second creation after a delete and recreation', 'old\n', remove + create + create.replace('+new', '+again')],
]) {
  test(name + ' refuses the conflicting path before repair', async () => {
    const files = Object.freeze({ f: original, g: 'one\n' });
    assert.deepEqual(applyDiff(files, update + patch), { changed: false, files });
    assert.equal(applyPatchToFile(original, patch), null);
    const result = await smartapplyDetailed(update + patch, files, offline);
    assert.deepEqual(result.files, { f: original, g: 'two\n' });
    assert.deepEqual(result.results.map(({ path, status }) => [path, status]), [['g', 'clean'], ['f', 'failed']]);
    assert.match(result.results[1].error, /conflict/);
    await assert.rejects(smartapply(patch, files, offline), SmartApplyError);
  });
}

test('forceLlm cannot bypass an existing file conflict', async () => {
  for (const patch of [remove, create]) {
    await assert.rejects(smartapply(patch, { f: 'local\n' }, { ...offline, forceLlm: true }), SmartApplyError);
  }
});

test('replaying a creation or a deletion is idempotent', async () => {
  for (const [files, patch] of [[{ f: 'new\n' }, create], [{}, remove]]) {
    assert.deepEqual(applyDiff(files, patch), { changed: false, files });
    assert.deepEqual(await smartapply(patch, files, offline), files);
  }
  assert.deepEqual(await smartapply(create + create, { f: '' }, offline), { f: 'new\n' });
  assert.deepEqual(await smartapply('--- a/f\n+++ /dev/null\n', { f: 'old\n' }, offline), {});
});

test('Git C escapes, UTF-8 octets and spaces identify the actual keys in multi-file diffs', async () => {
  const encoded = String.raw`d/\346\227\245\360\237\230\200\"\\\t.txt`;
  const decoded = 'd/日😀"\\\t.txt';
  const spaced = 'report b/final ';
  const diff = update
    + `diff --git "a/${encoded}" "b/${encoded}"\n--- "a/${encoded}"\n+++ "b/${encoded}"\n@@ -1 +1 @@\n-old\n+new\n`
    + `diff --git a/${spaced} b/${spaced}\n--- a/${spaced}\t\n+++ b/${spaced}\t\n@@ -1 +1 @@\n-old\n+new\n`;
  const files = { g: 'one\n', [decoded]: 'old\n', [spaced]: 'old\n' };
  const expected = { g: 'two\n', [decoded]: 'new\n', [spaced]: 'new\n' };
  assert.deepEqual(parseDiffPerFile(diff).map(([path]) => path), Object.keys(files));
  assert.deepEqual(applyDiff(files, diff), { changed: true, files: expected });
  assert.deepEqual(await smartapply(diff, files, offline), expected);
});

test('empty Git files with spaces or quoted paths need no ---/+++ pair', async () => {
  const diff = 'diff --git "a/\\303\\251" "b/\\303\\251"\nnew file mode 100644\nindex 0000000..e69de29\n'
    + 'diff --git a/spaced file b/spaced file\ndeleted file mode 100644\nindex e69de29..0000000\n';
  const files = { 'spaced file': '' };
  assert.deepEqual(applyDiff(files, diff), { changed: true, files: { é: '' } });
  assert.deepEqual(await smartapply(diff, files, offline), { é: '' });
});

test('invalid Git names and unsupported operations reject the whole patch before edits', async () => {
  const files = { g: 'one\n', f: 'local\n' };
  for (const patch of [
    '--- "a/\\377"\n+++ "b/\\377"\n',
    '--- "a/\\q"\n+++ "b/\\q"\n',
    '--- "a/unterminated\n+++ b/f\n',
    '--- "/dev/null"\n+++ b/f\n',
    '--- a/f\n+++ "/dev/null"\n',
    '--- a/f\n+++ b/g\n',
    'a/f\n+++ b/g\n@@\n-old\n+new\n',
    'diff --git a/f b/f\n--- a/g\n+++ /dev/null\n',
    'diff --git a/f b/other\nsimilarity index 100%\nrename from f\nrename to other\n',
    'diff --git a/f b/f\nBinary files a/f and b/f differ\n',
    'diff --git a/f b/f\nGIT binary patch\n',
  ]) {
    const diff = update + patch;
    assert.throws(() => parseDiffPerFile(diff), SyntaxError);
    assert.deepEqual(applyDiff(files, diff), { changed: false, files });
    await assert.rejects(smartapplyDetailed(diff, files, offline), SmartApplyError);
  }
});

test('mixed envelope directives replay on each preceding result', async () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: g', '@@ context label', '-one', '+two', '*** End of File',
    '*** Delete File: f',
    '*** Add File: f', '+first', '+', '+last',
    '*** Update File: f', '-first', '+revised',
    '*** Add File: empty file',
    '*** Delete File: obsolete',
    '*** End Patch',
  ].join('\n');
  const files = { f: 'gone\n', g: 'one\n', obsolete: 'remove\n' };
  const expected = { f: 'revised\n\nlast\n', g: 'two\n', 'empty file': '' };
  assert.deepEqual(applyDiff(files, patch), { changed: true, files: expected });
  const result = await smartapplyDetailed(patch, files, offline);
  assert.deepEqual(result.files, expected);
  assert.deepEqual(result.results.map(({ path, status }) => [path, status]), [
    ['g', 'clean'], ['f', 'clean'], ['empty file', 'clean'], ['obsolete', 'deleted'],
  ]);
  assert.equal(applyPatchToFile(files.f, parseDiffPerFile(patch)[1][1]), expected.f);
  assert.equal(applyPatchToFile(files.f, patch), null);
});

test('invalid envelopes cannot partially delete files or call the model', async () => {
  const files = { f: 'keep\n' };
  for (const tail of [
    '*** Add File: g\n-unexpected\n*** End Patch',
    '*** Delete File: g\n+unexpected\n*** End Patch',
    '*** Update File: g\n*** Move to: h\n*** End Patch',
    '*** Add File: \n+missing\n*** End Patch',
    '*** Add File: g\n+incomplete',
    '*** Begin Patch\n*** End Patch',
  ]) {
    const patch = '*** Begin Patch\n*** Delete File: f\n' + tail;
    assert.deepEqual(applyDiff(files, patch), { changed: false, files });
    await assert.rejects(smartapply(patch, files, offline), SmartApplyError);
  }
});

test('Git mnemonic prefixes require matching preambles and preserve real directory names', async () => {
  for (const [from, to] of ['ab', 'ba', 'iw', 'wi', 'ci', 'ic', 'cw', 'wc', '12', '21']) {
    const source = from + '/i/f', dest = to + '/i/f';
    const patch = `diff --git ${source} ${dest}\n--- ${source}\n+++ ${dest}\n@@ -1 +1 @@\n-old\n+new\n`;
    assert.deepEqual(await smartapply(patch, { 'i/f': 'old\n' }, offline), { 'i/f': 'new\n' });
  }
  for (const prefix of ['', 'a/', 'b/', 'c/', 'i/']) {
    const path = prefix + 'f';
    const patch = `diff --git ${path} ${path}\n--- ${path}\n+++ ${path}\n@@ -1 +1 @@\n-old\n+new\n`;
    assert.deepEqual(await smartapply(patch, { [path]: 'old\n' }, offline), { [path]: 'new\n' });
  }
  assert.throws(() => parseDiffPerFile('diff --git i/f w/f\n--- i/f\n+++ c/f\n'), SyntaxError);
});

test('indexed Git and Add File envelopes can add a line starting with plus', async () => {
  for (const [diff, before] of [
    ['diff --git a/f b/f\nindex ce01362..fd38861 100644\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-hello\n++\n', 'hello\n'],
    ['*** Begin Patch\n*** Add File: f\n++\n*** End Patch', ''],
  ]) {
    assert.equal(applyPatchToFile(before, parseDiffPerFile(diff)[0][1]), '+\n');
    assert.deepEqual(applyDiff({ f: before }, diff), { changed: true, files: { f: '+\n' } });
    assert.deepEqual(await smartapply(diff, { f: before }, offline), { f: '+\n' });
  }
});

test('an indexed Git deletion checks the original terminators and EOF marker', async () => {
  const preamble = 'diff --git a/f b/f\ndeleted file mode 100644\nindex 3367afd..0000000\n';
  for (const ending of ['\n', '\r\n', '']) {
    const diff = preamble + (ending === '\r\n' ? remove.replace('-old\n', '-old\r\n')
      : remove + (ending ? '' : '\\ No newline at end of file\n'));
    for (const actual of ['\n', '\r\n', '', '\r']) {
      const before = { f: 'old' + actual };
      const ok = ending === actual;
      assert.deepEqual(applyDiff(before, diff), { changed: ok, files: ok ? {} : before });
      const result = await smartapplyDetailed(diff, before, offline);
      assert.deepEqual(result.files, ok ? {} : before);
      assert.equal(result.results[0].status, ok ? 'deleted' : 'failed');
    }
  }
});

test('indexed zero-context insertions preserve literal LF among CRLF rows', async () => {
  const diff = 'diff --git a/f b/f\nindex ed10364..831d23c 100644\n--- a/f\n+++ b/f\n@@ -1,0 +2 @@\n+new\n';
  const files = { f: 'one\r\ntwo\r\n' };
  const expected = { f: 'one\r\nnew\ntwo\r\n' };
  assert.deepEqual(applyDiff(files, diff), { changed: true, files: expected });
  assert.deepEqual(await smartapply(diff, files, offline), expected);
});

test('a bare word before a fenced diff cannot overwrite a file with the diff itself', async () => {
  const fence = ['```diff', update.trimEnd(), '```'].join('\n');
  const files = { g: 'one\n', Here: 'preserve\n' };
  for (const label of ['g', 'Here']) {
    const diff = label + '\n' + fence;
    const expected = { ...files, g: 'two\n' };
    assert.deepEqual(applyDiff(files, diff), { changed: true, files: expected });
    assert.deepEqual(await smartapply(diff, files, offline), expected);
  }
  const save = '`change.diff`\n' + fence;
  assert.deepEqual(await smartapply(save, files, offline), { ...files, 'change.diff': update });
});
