import assert from 'node:assert/strict';
import { test } from 'node:test';
import { smartapply, smartapplyDetailed, SmartApplyError } from '../src/gptdiff.js';

const header = '--- a/settings.ini\n+++ b/settings.ini\n';
const fuzzy = (section) => `@@ -3,2 +3,2 @@\n [${section}]\n-mode = "old"\n+mode = "new"`;
const base = () => Array.from({ length: 420 }, (_, i) => `    k${i} = 0`);
const edit = s => s.replace("mode = 'old'", 'mode = "new"');

test('clean sibling adds a line; overlapping fuzzy windows use original coordinates and only send their own hunk', async () => {
  const lines = base();
  lines.splice(180, 2, '[red]', "mode = 'old'");
  lines.splice(204, 2, '[blue]', "mode = 'blue-old'");
  const source = lines.join('\r\n');
  const diff = header + '@@ -21 +21,2 @@\n-    k20 = 0\n+added\n+extra\n' + fuzzy('red') + '\n' + fuzzy('blue').replace('"old"', '"blue-old"');
  const seen = [];
  const result = await smartapply(diff, { 'settings.ini': source }, {
    callLlmForApply: async (_path, region, hunk) => {
      const index = hunk.includes('[red]') ? 180 : 204;
      assert.equal(region, lines.slice(index-60, index+62).join('\r\n') + '\r\n');
      assert.match(hunk, /^@@ -61,2 \+61,2 @@/);
      assert.equal(hunk.split('@@ -').length, 2);
      seen.push(index);
      const target = lines[index] + '\r\n' + lines[index + 1];
      return region.replace(target, target.replace(/'(?:blue-)?old'/, '"new"')).replaceAll('\r\n', '\n');
    },
  });
  assert.deepEqual(seen, [180, 204]);
  assert.equal(result['settings.ini'], source.replace('    k20 = 0', 'added\r\nextra').replace(/mode = '(?:blue-)?old'/g, 'mode = "new"'));
});

test('ambiguous or contradictory anchors use the original file and patch once', async () => {
  for (const ambiguous of [true, false]) {
    const lines = base();
    lines.splice(180, 2, '[red]', "mode = 'old'");
    if (ambiguous) lines.splice(300, 2, '[red]', "mode = 'old'");
    else lines[181] = 'unrelated = true';
    const source = lines.join('\n');
    const diff = header + fuzzy('red');
    let calls = 0;
    const providerError = new Error('provider error');
    await assert.rejects(smartapply(diff, { 'settings.ini': source }, {
      callLlmForApply: async (_path, text, patch) => {
        calls++;
        assert.equal(text, source);
        assert.equal(patch, diff);
        throw providerError;
      },
    }), error => error === providerError);
    assert.equal(calls, 1);
  }
});

test('EOF repair preserves the last line ending and a fenced block in the excerpt', async () => {
  const lines = base();
  lines.splice(380, 3, '```ini', 'literal example', '```');
  lines.splice(-2, 2, '[red]', "mode = 'old'");
  for (const ending of ['', '\r\n']) {
    const source = lines.join('\r\n') + ending;
    const result = await smartapply(header + fuzzy('red'), { 'settings.ini': source }, {
      callLlmForApply: async (_path, region) => {
        assert.equal(region, lines.slice(-62).join('\r\n') + ending);
        return edit(region);
      },
    });
    assert.equal(result['settings.ini'], edit(source));
  }
});

test('EOF repair removes the final newline only if the patch asks for it', async () => {
  const lines = base();
  lines.splice(-2, 2, '[red]', "mode = 'old'");
  const source = lines.join('\n') + '\n', marker = '\n\\ No newline at end of file';
  for (const [patch, expected, tail = ''] of [
    [fuzzy('red') + marker, edit(source).slice(0, -1)],
    // The marked old row contradicts the file, so the markers ask for no change.
    [fuzzy('red').replace('"old"', '"old"' + marker) + marker, edit(source)],
    [fuzzy('red').replace('"old"', '"old"' + marker), edit(source)],
    // A repeated row can only mean the line break.
    [fuzzy('red') + '\n-tail' + marker + '\n+tail' + marker, edit(source) + 'tail', 'tail\n'],
    // Git never marks an earlier row, so that one says nothing about the file.
    [fuzzy('red').replace('[red]', '[red]' + marker) + marker, edit(source).slice(0, -1)],
  ]) {
    const result = await smartapply(header + patch, { 'settings.ini': source + tail }, { callLlmForApply: async (_path, region) => edit(region) });
    assert.equal(result['settings.ini'], expected);
  }
});

test('an empty region, truncated padding or collateral edits cannot produce a successful splice', async () => {
  const lines = base();
  lines.splice(180, 2, '[red]', "mode = 'old'");
  const source = lines.join('\n');
  for (const corrupt of [() => '', s => edit(s).slice(15), s => edit(s).replace('k155', 'oops'),
    s => s.replace("mode = 'old'", 'wrong value')]) {
    let calls = 0;
    await assert.rejects(smartapply(header + fuzzy('red'), { 'settings.ini': source }, {
      callLlmForApply: async (_path, region) => {
        calls++;
        assert.ok(region.length < source.length);
        return corrupt(region);
      },
    }), SmartApplyError);
    assert.equal(calls, 1);
  }
});

test('a stray diff marker makes the regional reply invalid', async () => {
  const lines = base();
  lines.splice(180, 2, '[red]', "mode = 'old'");
  const source = lines.join('\n');
  await assert.rejects(smartapply(header + fuzzy('red'), { 'settings.ini': source }, {
    callLlmForApply: async (_path, region) => region.replace("mode = 'old'", '-mode = "new"'),
  }), SmartApplyError);
});

test('an out-of-diff region fails the detailed path without changing the original', async () => {
  const lines = base();
  lines.splice(180, 2, '[red]', "mode = 'old'");
  const source = lines.join('\r\n');
  const patch = header + fuzzy('red');
  let calls = 0;
  const result = await smartapplyDetailed(patch, { 'settings.ini': source }, {
    callLlmForApply: async (_path, region) => {
      calls++;
      assert.ok(region.length < source.length);
      return region.replace("mode = 'old'", 'unsolicited');
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.results[0].status, 'failed');
  assert.equal(result.files['settings.ini'], source);
});

test('full-file repairs retain indentation, blank rows, trailing spaces and exact EOF', async () => {
  for (const [prefix, eol, suffix] of [
    ['', '\n', '\n'],
    ['\r\n', '\r\n', '\r\n\r\n'],
    ['\n\n', '\n', ''],
    ['\r', '\r', '\r'],
  ]) {
    const original = prefix + '    export const timeout = 3000;' + eol + '    keep();  ' + suffix;
    const expected = original.replace('3000', '5000');
    const row = 1 + (prefix.match(/\r\n|[\r\n]/g)?.length ?? 0);
    const diff = header + `@@ -${row} +${row} @@\n-    export const timeout = 2500;\n+    export const timeout = 5000;\n`;
    for (const response of [
      expected,
      '  <think>notes</think>' + eol + expected,
      '> Reasoning\nnotes\nReasoned for 3 seconds' + eol + expected,
      '> Reasoning\nnotes\nReasoned for 3 seconds' + eol + '  <think>more</think>' + eol + expected,
      expected + '<think>unfinished',
    ]) {
      for (const forceLlm of [false, true]) {
        let calls = 0;
        const result = await smartapply(diff, { 'settings.ini': original }, {
          forceLlm,
          callLlmForApply: async () => { calls++; return response; },
        });
        assert.equal(calls, 1);
        assert.equal(result['settings.ini'], expected);
      }
    }
  }
});
