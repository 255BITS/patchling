import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeletionPatch } from '../src/applydiff.js';
import {
  PatchError, SmartApplyError, applyAnchored, applyDiff, applyPatchToFile, parseDiffPerFile, planAnchored,
  smartapply, smartapplyDetailed,
} from '../src/index.js';
import fixture from './fixtures/executor-contract.json' with { type: 'json' };

const has = (files, path) => Object.prototype.hasOwnProperty.call(files, path);
// Object literals would drop a file called __proto__.
const sorted = files => Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1));

for (const { id, rule, original, diff, anchored, strict } of fixture.cases) {
  test(`contract ${rule} / ${id}`, () => {
    const files = Object.freeze(Object.fromEntries(Object.entries(original)));
    if (anchored.files) {
      assert.deepEqual(sorted(applyAnchored(diff, files)), sorted(anchored.files));
      const plan = planAnchored(diff, files);
      assert.deepEqual(sorted(plan.files), sorted(anchored.files));
      assert.deepEqual(plan.pending, []);
    } else {
      assert.throws(() => applyAnchored(diff, files), error => {
        assert.ok(error instanceof PatchError && error instanceof SyntaxError, String(error));
        assert.deepEqual({ code: error.code, path: error.path }, anchored);
        return true;
      });
    }
    if (strict) {
      const expected = strict.refused ? original : strict.files;
      const result = applyDiff(files, diff);
      assert.deepEqual(sorted(result.files), sorted(expected));
      assert.equal(result.changed, JSON.stringify(sorted(expected)) !== JSON.stringify(sorted(original)));
    }
    assert.deepEqual(sorted(files), sorted(original));
  });
}

// The per-file strings carry labels, end-of-file markers, line endings and counts.
const REPLAY_DIFFERS = [
  // Only the file map settles these headers.
  'header-shaped-rows-the-file-contains',
  'identical-prefix-only-literal-exists',
  // applyDiff trusts exact counts. applyPatchToFile refuses when every added row is doubled.
  'all-additions-doubled',
  'doubled-plus-evidence-is-per-hunk',
  // The map shows that the quoted name is a file.
  'bare-hunk-below-path-with-space',
  // The single-file functions read context rows literally.
  'blank-context-past-the-end', 'blank-context-past-an-unterminated-end', 'two-blank-context-rows-past-the-end',
  'blank-context-past-an-insertion-at-the-end',
];
test('per-file patch strings replay to the same files', () => {
  const differs = [];
  for (const { id, original, diff, strict } of fixture.cases) {
    if (!strict?.files) continue;
    const files = new Map(Object.entries(original));
    let failed = false;
    for (const [path, patch] of parseDiffPerFile(diff)) {
      const updated = applyPatchToFile(files.get(path) ?? '', patch);
      if (updated === null) failed = true;
      else if (isDeletionPatch(patch)) files.delete(path);
      else files.set(path, updated);
    }
    const actual = sorted(Object.fromEntries(files));
    if (failed || JSON.stringify(actual) !== JSON.stringify(sorted(strict.files))) differs.push(id);
  }
  assert.deepEqual(differs, REPLAY_DIFFERS);
});

const noModel = { model: 'stub', async callLlmForApply() { throw new Error('unexpected model request'); } };
const edit = (path, from = 'old', to = 'new') => `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n+${to}\n`;
const refusal = (code, path) => error => {
  assert.ok(error instanceof SmartApplyError, String(error));
  assert.deepEqual({ code: error.code, path: error.path }, { code, path });
  return true;
};

test('PatchError locates the failing hunk', () => {
  assert.throws(() => applyAnchored(edit('x'), { x: 'other\n' }), error => {
    assert.equal(error.code, 'no_match');
    assert.equal(error.path, 'x');
    assert.equal(error.section, 1);
    assert.equal(error.hunk, 1);
    assert.equal(typeof error.reason, 'string');
    return true;
  });
});

test('S2 smartapply and applyDiff refuse paths outside the map', async () => {
  for (const path of ['../x', '/x', 'C:/x', 'a\\..\\x', 'd//x', './x']) {
    const diff = `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+new\n`;
    await assert.rejects(smartapply(diff, {}, noModel), refusal('unsafe_path', path));
    assert.deepEqual(applyDiff({}, diff), { files: {}, changed: false });
  }
  // The caller already chose this name.
  assert.deepEqual(await smartapply(edit('../x'), { '../x': 'old\n' }, noModel), { '../x': 'new\n' });
  await assert.rejects(smartapply(edit('../x'), { '../x': 'old\n' }, { ...noModel, anchoredContext: true }),
    refusal('unsafe_path', '../x'));
});

test('S3 smartapply never writes into .git', async () => {
  for (const path of ['.git/config', 'sub/.GIT/hooks/x', '.git. /x', 'git~1/x']) {
    await assert.rejects(smartapply(edit(path), { [path]: 'old\n' }, noModel), refusal('unsafe_path', path));
  }
  assert.deepEqual(await smartapply(edit('.github/x'), { '.github/x': 'old\n' }, noModel), { '.github/x': 'new\n' });
});

test('SmartApplyError has a code for a local refusal only', async () => {
  const create = '--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+new\n';
  await assert.rejects(smartapply(create, { x: 'old\n' }, noModel), refusal('already_exists', 'x'));
  await assert.rejects(smartapply('--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-other\n', { x: 'old\n' }, noModel),
    refusal('incomplete_deletion', 'x'));
  await assert.rejects(smartapply('--- a/x\n+++ b/y\n@@ -1 +1 @@\n-old\n+new\n', { x: 'old\n' }, noModel),
    refusal('invalid_patch', null));
  const block = 'x\n<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE\n';
  await assert.rejects(smartapply(block, { x: 'old\nold\n' }, noModel), refusal('ambiguous', 'x'));
  await assert.rejects(smartapply(block, { x: 'other\n' }, noModel), refusal('no_match', 'x'));
  const wrongRewrite = { model: 'stub', forceLlm: true, async callLlmForApply() { return 'unrelated\n'; } };
  await assert.rejects(smartapply(edit('x'), { x: 'old\nkeep\n' }, wrongRewrite), refusal(null, null));
});

test('smartapplyDetailed reports codes per file and never a provider code', async () => {
  const diff = edit('ok') + edit('.git/x') + edit('model');
  const { files, results } = await smartapplyDetailed(diff, { ok: 'old\n', model: 'other\n' }, {
    model: 'stub',
    async callLlmForApply() { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); },
  });
  assert.deepEqual(files, { ok: 'new\n', model: 'other\n' });
  assert.deepEqual(results.map(({ path, status, code }) => ({ path, status, code })), [
    { path: 'ok', status: 'clean', code: undefined },
    { path: '.git/x', status: 'failed', code: 'unsafe_path' },
    { path: 'model', status: 'failed', code: undefined },
  ]);
  assert.equal('code' in results[2], false);
});

test('R1 errors from an injected model propagate unchanged', async () => {
  const thrown = new PatchError('from the client', { code: 'no_match' });
  await assert.rejects(smartapply(edit('x'), { x: 'other\n' }, {
    model: 'stub', async callLlmForApply() { throw thrown; },
  }), error => error === thrown);
});

test('M2 a repeated labelled patch never edits the next block', async () => {
  const diff = '*** Begin Patch\n*** Update File: x\n@@ class A:\n-  x = 1\n+  x = 2\n*** End Patch\n';
  const once = applyAnchored(diff, { x: 'class A:\n  x = 1\nclass B:\n  x = 1\n' });
  assert.deepEqual(once, { x: 'class A:\n  x = 2\nclass B:\n  x = 1\n' });
  assert.throws(() => applyAnchored(diff, once), { code: 'no_match', reason: 'label_mismatch' });
  assert.equal(planAnchored(diff, once).hunks[0].reason, 'label_mismatch');
  let calls = 0;
  const callLlmForApply = async () => { calls++; return once.x; };
  await smartapply(diff, once, { model: 'stub', callLlmForApply }).catch(() => {});
  assert.equal(calls, 1);
  await assert.rejects(smartapply(diff, once, { ...noModel, anchoredContext: true }), refusal('no_match', 'x'));
});

test('M2 smartapply asks the model to place an ambiguous unnumbered hunk', async () => {
  const diff = '--- a/x\n+++ b/x\n@@\n-old\n+new\n';
  const files = { x: 'old\nkeep\nold\n' };
  assert.deepEqual(applyDiff(files, diff), { files, changed: false });
  let calls = 0;
  const result = await smartapply(diff, files, {
    model: 'stub', async callLlmForApply() { calls++; return 'old\nkeep\nnew\n'; },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { x: 'old\nkeep\nnew\n' });
});

test('M2 a label places a hunk whose context drifted, and never guesses', async () => {
  const body = 'def run(request):\n    x = 1\n';
  const files = { x: `a = 0\n${body}b = 0\n${body}c = 0\n${body}` };
  const diff = label => `--- a/x\n+++ b/x\n@@ @@ ${label}\n def run(req):\n-    x = 1\n+    x = req\n`;
  assert.deepEqual(await smartapply(diff('c = 0'), files, noModel),
    { x: `a = 0\n${body}b = 0\n${body}c = 0\n${body.replace('1', 'request')}` });
  await assert.rejects(smartapply(diff('b = 0'), files, noModel), /unexpected model request/);
  await assert.rejects(smartapply(diff(''), files, noModel), /unexpected model request/);
  // One context row is only found beside another copy than the labelled one.
  const drifted = { x: 'A:\n  x = 1;\nB:\n  x = 1;\nmid = 0\nC:\n  x = 1;\n' };
  await assert.rejects(smartapply('--- a/x\n+++ b/x\n@@ @@ B:\n mid = 0\n gone\n-  x = 1\n+  x = 2\n', drifted, noModel),
    /unexpected model request/);
});

test('P14 smartapply refuses a new file whose rows all lack a +', async () => {
  for (const { id, original, diff } of fixture.cases.filter(({ id, rule, anchored }) => rule === 'P14' && /^creation-with/.test(id) && anchored.code)) {
    for (const options of [{}, { anchoredContext: true }, { forceLlm: true }]) {
      await assert.rejects(smartapply(diff, original, { ...noModel, ...options }), refusal('invalid_patch', 'n'), id);
    }
  }
});

const search = '<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE\n';
const refusedReplies = {
  'command fence': `\`\`\`diff\n${edit('x')}\`\`\`\n\nRun:\n\`\`\`bash\npython x\n\`\`\`\n`,
  'raw and fenced patch': `${edit('x')}\nand\n\`\`\`diff\n${edit('y')}\`\`\`\n`,
  'raw patch and SEARCH block': `${edit('x')}y\n${search}`,
};
for (const [name, diff] of Object.entries(refusedReplies)) {
  test(`anchored smartapply never ignores a refused reply: ${name}`, async () => {
    const files = { x: 'old\n', y: 'old\n' }, options = { ...noModel, anchoredContext: true };
    await assert.rejects(smartapply(diff, files, options), refusal('invalid_patch', null));
    await assert.rejects(smartapplyDetailed(diff, files, options), refusal('invalid_patch', null));
  });
}

test('M1 no end-of-file marker outweighs a line number that names a copy', async () => {
  const marker = '\\ No newline at end of file\n', text = '[a]\nold\n[b]\nold';
  const anchored = { ...noModel, anchoredContext: true };
  const at = (line, ...marked) => `--- a/x\n+++ b/x\n@@ -${line} +${line} @@\n-old\n${marked.includes('old') ? marker : ''}`
    + `+new\n${marked.includes('new') ? marker : ''}`;
  for (const [source, ...marked] of [[text, 'old'], [text, 'new'], [text, 'old', 'new'], [text + '\n', 'new']]) {
    const files = { x: source };
    assert.equal(applyPatchToFile(source, at(2, ...marked)), null);
    await assert.rejects(smartapply(at(2, ...marked), files, noModel), /unexpected model request/);
    await assert.rejects(smartapply(at(2, ...marked), files, anchored), refusal('ambiguous', 'x'));
    // The portable functions decide by the marker.
    const expected = '[a]\nold\n[b]\nnew' + (marked.includes('new') ? '' : '\n');
    assert.deepEqual(applyAnchored(at(2, ...marked), files), { x: expected });
    for (const options of [noModel, anchored]) {
      assert.deepEqual(await smartapplyDetailed(at(4, ...marked), files, options),
        { files: { x: expected }, results: [{ path: 'x', status: 'clean', error: null }] });
    }
  }
  // Line 1 is no copy. A marker on an added row cannot settle that, since nothing confirms it.
  const files = { x: text + '\n' };
  await assert.rejects(smartapply(at(1, 'new'), files, anchored), refusal('ambiguous', 'x'));
  await assert.rejects(smartapply(at(1, 'new'), files, noModel), /unexpected model request/);
  assert.deepEqual(applyAnchored(at(1, 'new'), files), { x: '[a]\nold\n[b]\nnew' });
  // A marker on the last old row fits only a file without a final line break.
  assert.deepEqual(await smartapplyDetailed(at(1, 'old'), { x: text }, anchored),
    { files: { x: text.replace(/old$/, 'new') + '\n' }, results: [{ path: 'x', status: 'clean', error: null }] });
  const gap = await smartapplyDetailed('--- a/x\n+++ b/x\n@@ -1,5 +1,5 @@\n one\n two\n three\n-old\n+new\n four\n',
    { x: 'one\ntwo\n// A note.\nthree\nold\nfour\n' }, anchored);
  assert.equal(gap.results[0].status, 'adapted');
});

test('anchored smartapply leaves the files alone for a plain sentence', async () => {
  const files = { x: 'old\n' };
  assert.deepEqual(await smartapply('There is nothing to change.', files, { ...noModel, anchoredContext: true }), files);
});

test('smartapply never drops an edit after a raw patch', async () => {
  await assert.rejects(smartapply(refusedReplies['raw patch and SEARCH block'], { x: 'old\n', y: 'old\n' }, noModel),
    { code: 'invalid_patch' });
});

test('smartapply never drops a whole file beside a patch', async () => {
  const file = path => `${path}\n\`\`\`\nnew\n\`\`\`\n\n`, patch = `\`\`\`diff\n${edit('x')}\`\`\`\n\n`;
  for (const diff of [patch + file('y'), file('y') + patch, file('app/my y.js') + file('y'), edit('x') + file('app/my y.js')]) {
    await assert.rejects(smartapply(diff, { x: 'old\n' }, noModel), refusal('invalid_patch', null), diff);
  }
  const example = 'Then run:\n```sh\nmake\n```\n';
  assert.deepEqual(await smartapply(patch + example, { x: 'old\n' }, noModel), { x: 'new\n' });
});

test('anchored smartapply never repeats an insertion', async () => {
  const diff = '--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n old\n+new\n', files = { x: 'old\nnew\n' };
  await assert.rejects(smartapply(diff, files, { ...noModel, anchoredContext: true }), refusal('ambiguous', 'x'));
  assert.deepEqual(planAnchored(diff, files).hunks[0].candidates, [[1, 1], [1, 2]]);
});

test('smartapply never cuts a Markdown file off at a fence of its own', async () => {
  const files = { 'README.md': '# Old\n\nKeep.\n' };
  const diff = 'README.md\n```\n# Demo\n\n```js\nrun();\n```\n\nThat is all.\n```\n';
  await assert.rejects(smartapply(diff, files, noModel), refusal('invalid_patch', null));
  assert.deepEqual(applyDiff(files, diff), { changed: false, files });
});

test('anchored smartapply refuses equally close places', async () => {
  const diff = '--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-gone\n+new\n b\n', files = { x: 'a\n1\nb\na\n2\nb\n' };
  assert.equal(planAnchored(diff, files).hunks[0].reason, 'ambiguous_match');
  await assert.rejects(smartapply(diff, files, { ...noModel, anchoredContext: true }), refusal('ambiguous', 'x'));
});

test('anchored smartapply creates a file from additions alone', async () => {
  const diff = '--- a/n\n+++ b/n\n@@ -0,0 +1 @@\n+new\n', options = { ...noModel, anchoredContext: true };
  assert.deepEqual(await smartapply(diff, {}, options), { n: 'new\n' });
  await assert.rejects(smartapply(edit('n'), {}, options), refusal('missing_file', 'n'));
});

test('M2 a label below the only site is never ignored', async () => {
  const files = { x: 'class A:\n    x = 1\nclass B:\n    y = 3\n' };
  const diff = '*** Begin Patch\n*** Update File: x\n@@ class B:\n-    x = 1\n+    x = 2\n*** End Patch\n';
  assert.equal(planAnchored(diff, files).hunks[0].reason, 'label_mismatch');
  await assert.rejects(smartapply(diff, files, { ...noModel, anchoredContext: true }), refusal('no_match', 'x'));
  await assert.rejects(smartapply(diff, files, noModel), /unexpected model request/);
});

test('R5 the content of a patched file must be a string', async () => {
  for (const content of [Buffer.from('old\n'), null]) {
    assert.throws(() => applyAnchored(edit('x'), { x: content }), TypeError);
    assert.throws(() => applyDiff({ x: content }, edit('x')), TypeError);
    await assert.rejects(smartapply(edit('x'), { x: content }, noModel), TypeError);
    assert.deepEqual(applyAnchored(edit('x'), { x: 'old\n', image: content }), { x: 'new\n', image: content });
  }
});

test('R5 wrong or reversed arguments are a TypeError', async () => {
  const files = { x: 'old\n' }, diff = edit('x');
  assert.throws(() => applyAnchored(files, diff), TypeError);
  assert.throws(() => planAnchored(diff), TypeError);
  assert.throws(() => applyDiff(diff, files), TypeError);
  assert.throws(() => applyAnchored(diff, new Map([['x', 'old\n']])), TypeError);
  await assert.rejects(smartapply(files, diff, noModel), TypeError);
  await assert.rejects(smartapplyDetailed(files, diff, noModel), TypeError);
});
