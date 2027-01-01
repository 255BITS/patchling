import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAnchored, applyDiff, planAnchored, smartapplyDetailed } from '../src/index.js';
import { stripThinkTags, swallowReasoning } from '../src/text.js';

const HEADER = '--- a/f\n+++ b/f\n';
const rows = (n, text = i => `line ${i}`) => Array.from({ length: n }, (_, i) => text(i));
const join = lines => lines.map(line => line + '\n').join('');
const block = (search, replacement) => `f\n<<<<<<< SEARCH\n${search}\n=======\n${replacement === null ? '' : replacement + '\n'}>>>>>>> REPLACE\n`;

/** Apply to one file and record every model request. */
async function smart(diff, original, options = {}, reply = '') {
  const calls = [];
  const callLlmForApply = async (path, source) => {
    calls.push(source);
    return reply;
  };
  const { files, results } = await smartapplyDetailed(diff, { f: original }, { callLlmForApply, ...options });
  return { text: files.f, result: results[0], calls };
}

test('a 10000-row replacement below a stale row is adapted or repaired', async () => {
  const old = rows(10000);
  const next = old.map(line => line + '!');
  const diff = `${HEADER}@@ -1,10001 +1,10001 @@\n header v1\n${join(old.map(line => '-' + line))}${join(next.map(line => '+' + line))}`;
  const expected = join(['header v2', ...next]);

  const adapted = await smart(diff, join(['header v2', ...old]));
  assert.deepEqual(adapted.result, { path: 'f', status: 'adapted', error: null });
  assert.equal(adapted.text, expected);
  assert.equal(adapted.calls.length, 0);

  const forced = await smart(diff, join(['header v2', ...old]), { forceLlm: true }, expected);
  assert.deepEqual(forced.result, { path: 'f', status: 'llm', error: null });
  assert.equal(forced.text, expected);
});

test('a 10000-row hunk with a misspelled deletion reaches the model', async () => {
  const source = rows(10000);
  const body = source.map((line, i) => (i === 5000 ? '-lines 5000\n+is here\n' : ` ${line}\n`)).join('');
  const expected = join(source.map((line, i) => (i === 5000 ? 'is here' : line)));
  const { text, result, calls } = await smart(`${HEADER}@@ -1,10000 +1,10000 @@\n${body}`, join(source), {}, expected);
  assert.deepEqual(result, { path: 'f', status: 'llm', error: null });
  assert.deepEqual(calls, [join(source)]);
  assert.equal(text, expected);
});

for (const [name, original, blocks, expected] of [
  ['a CR row meets an LF row and becomes one CRLF row', 'a\rb\r\nc\n\nd\n', [['b\nc', 'x'], ['x', 'y']], 'a\ry\r\n\nd\n'],
  ['a removed row joins a CR row to an LF row', 'a\rb\n\nc\n', [['b', null], ['a\nc', 'z']], 'z\r\n'],
  ['an unterminated empty row is dropped', 'a\nb', [['b', '\n'], ['a', 'z']], 'z\n\n'],
  ['a block can edit the result of the block above it', 'a\nb\nc\n', [['b', 'x\ny\nz'], ['y\nz\nc', 'end']], 'a\nx\nend\n'],
]) {
  test('edit blocks in sequence / ' + name, () => {
    const { changed, files } = applyDiff({ f: original }, blocks.map(pair => block(...pair)).join(''));
    assert.ok(changed);
    assert.equal(files.f, expected);
  });
}

// Compare work at n and 4n. Quadratic work grows 16 times, linear work 4 times.
// CPU time, the best of three runs and an allowance keep this stable on a busy machine.
async function cpu(run) {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const start = process.cpuUsage();
    await run();
    const { user, system } = process.cpuUsage(start);
    best = Math.min(best, (user + system) / 1000);
  }
  return best;
}

const reachesModel = async (diff, original) => {
  let calls = 0;
  const { result } = await smart(diff, original, { callLlmForApply: () => { calls++; throw new Error('model'); } });
  assert.equal(result.error, 'model');
  assert.equal(calls, 1);
};
const code = i => `  const value_${i} = compute(${(i * 7919) % 10007});`;

const LOADS = {
  'many anchored hunks in a large file': [10000, n => {
    const source = rows(n, code);
    const hunks = rows(n / 40, i => i * 40 + 9)
      .map(at => `@@ -${at + 1},2 +${at + 1},2 @@\n ${source[at]}\n-${source[at + 1]}\n+changed ${at}\n`);
    return () => assert.equal(planAnchored(HEADER + hunks.join(''), { f: join(source) }).pending.length, 0);
  }],
  'line numbers just past or before each hunk': [40000, n => {
    const source = rows(n, code);
    const diffs = [-1, 1].map(off => HEADER + rows(n / 40, i => i * 40 + 9)
      .map(at => `@@ -${at + 1 + off},2 +${at + 1 + off},2 @@\n ${source[at]}\n-${source[at + 1]}\n+changed ${at}\n`).join(''));
    return () => diffs.forEach(diff => assert.ok(applyDiff({ f: join(source) }, diff).changed));
  }],
  'many SEARCH blocks in a large file': [5000, n => {
    const source = rows(n, code);
    const edits = rows(n / 40, i => block(source[i * 40 + 9], `changed ${i}`)).join('');
    return () => assert.ok(applyDiff({ f: join(source) }, edits).changed);
  }],
  'a whole-file hunk with one stale row': [200, n => {
    const source = rows(n, code);
    const body = source.map((line, i) => (i === n / 2 ? `-${line}\n+changed\n` : ` ${i ? line : '// old heading'}\n`)).join('');
    return async () => assert.equal((await smart(`${HEADER}@@ -1,${n} +1,${n} @@\n${body}`, join(source))).result.status, 'adapted');
  }],
  'an insertion between absent rows': [4000, n => {
    const diff = `${HEADER}@@ -9,2 +9,3 @@\n const alpha = load(first, second);\n+added();\n const beta = store(first, second);\n`;
    return () => reachesModel(diff, join(rows(n, code)));
  }],
  'a repetitive file and SEARCH block': [4000, n => {
    const edit = block(join(rows(n / 2, () => 'a')) + 'b', 'c');
    return () => assert.equal(applyDiff({ f: join(rows(n, () => 'a')) }, edit).changed, false);
  }],
  'a repetitive file and anchored hunk': [4000, n => {
    const diff = `${HEADER}@@\n${join(rows(n / 2, () => ' a'))}-b\n+c\n`;
    return () => assert.throws(() => applyAnchored(diff, { f: join(rows(n, () => 'a')) }), { code: 'no_match' });
  }],
  'a run of spaces inside a line': [15000, n => {
    const original = `x${' '.repeat(n)}y\nkeep\n`;
    return async () => {
      assert.equal(applyDiff({ f: original }, block('gone', 'new')).changed, false);
      await reachesModel(`${HEADER}@@ -1,2 +1,2 @@\n x\n-gone\n+new\n`, original);
    };
  }],
  'a drifted long line': [900, n => {
    const diff = `${HEADER}@@\n ${'ax'.repeat(n / 2)}\n-old\n+new\n`;
    return async () => assert.equal((await smart(diff, `${'ya'.repeat(n / 2)}\nold\n`)).result.status, 'adapted');
  }],
  'a reply that scatters the added rows': [250, n => {
    const source = rows(n, i => `call(ctx, v${i})`), added = rows(n, i => `use(ctx, v${i})`);
    const quoted = source.map((line, i) => ' ' + (i < n - 3 ? line : 'stale' + i));
    const diff = `${HEADER}@@ -1,${n} +1,${2 * n} @@\n${join([...quoted, ...added.map(line => '+' + line)])}`;
    const reply = join(source.flatMap((line, i) => [added[i], line]));
    return async () => assert.equal((await smart(diff, join(source), {}, reply)).calls.length, 1);
  }],
  'reasoning without an end': [400, n => {
    const text = '> Reasoning\n'.repeat(n) + 'Reasoned\n'.repeat(n);
    return () => {
      assert.deepEqual(swallowReasoning(text), [text.trim(), '']);
      assert.equal(stripThinkTags(text, true), text);
      assert.equal(stripThinkTags('<think>'.repeat(n * 20)), '');
    };
  }],
};

for (const [name, [n, prepare]] of Object.entries(LOADS)) {
  test('work grows with the input / ' + name, async () => {
    const small = await cpu(prepare(n)), large = await cpu(prepare(4 * n));
    assert.ok(large < 9 * small + 250, `${n}: ${small.toFixed(1)} ms, ${4 * n}: ${large.toFixed(1)} ms`);
  });
}
