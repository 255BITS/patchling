import assert from 'node:assert/strict';
import test from 'node:test';
import { transform, SmartApplyError } from '../src/index.js';

const files = { 'n.json': '0\n', 'untouched': 'keep' };
const goal = 'Update the number';

function generator(prompts) {
  return {
    callLlm: async ({ messages }) => {
      prompts.push(messages[1].content);
      const n = prompts.length;
      const [, current] = /File: n\.json\nContent:\n(\d+)\n/.exec(messages[1].content);
      const diff = `--- a/n.json\n+++ b/n.json\n@@ -1 +1 @@\n-${current}\n+${n}\n`;
      return { choices: [{ message: { content: '```diff\n' + diff + '```' } }] };
    },
  };
}

for (const [target, maxRounds, verified, rounds] of [[1, 3, true, 1], [3, 3, true, 3], [4, 2, false, 2]]) {
  test(`transform aiming for ${target} with ${maxRounds} rounds`, async () => {
    const prompts = [];
    const verify = async (candidate) => {
      const n = JSON.parse(candidate['n.json']);
      delete candidate.untouched;
      if (n !== target) throw new Error(`got ${n}, need ${target}`);
    };
    const result = await transform(files, goal, { verify, maxRounds, generate: generator(prompts) });

    assert.equal(result.verified, verified);
    assert.equal(prompts.length, rounds);
    assert.deepEqual(result.files, { 'n.json': `${rounds}\n`, untouched: 'keep' });
    assert.deepEqual(files, { 'n.json': '0\n', untouched: 'keep' });
    assert.equal(result.log.length, rounds);
    for (const [index, entry] of result.log.entries()) {
      const n = index + 1;
      assert.equal(entry.round, n);
      assert.match(entry.diff, new RegExp(`\\+${n}\\n`));
      assert.ok(prompts[index].includes(goal));
      assert.ok(prompts[index].includes(`File: n.json\nContent:\n${index}\n`));
      if (index) assert.ok(prompts[index].includes(result.log[index - 1].error));
      assert.equal(entry.error, n === target ? null : `Error: got ${n}, need ${target}`);
    }
  });
}

test('refused smartapply retries from the last applied state', async () => {
  const prompts = [];
  const generate = generator(prompts);
  let calls = 0;
  const result = await transform(files, goal, {
    generate,
    apply: {
      forceLlm: true,
      callLlmForApply: async () => {
        if (++calls === 1) throw new SmartApplyError('refused');
        return '2\n';
      },
    },
    verify: (candidate) => JSON.parse(candidate['n.json']) === 2,
  });
  assert.equal(result.verified, true);
  assert.equal(result.log.length, 2);
  assert.match(result.log[0].error, /refused/);
  assert.ok(prompts[1].includes('File: n.json\nContent:\n0\n'));
  assert.ok(prompts[1].includes('refused'));
});

test('validates the round budget and verifier before generation', async () => {
  for (const maxRounds of [0, -1, 1.5, Infinity, true]) {
    await assert.rejects(transform(files, goal, { verify: () => true, maxRounds }), /positive integer/);
  }
  await assert.rejects(transform(files, goal, { verify: false }), /verify must be a function/);
});

test('provider failures propagate without retry', async () => {
  let calls = 0;
  const failure = new Error('provider offline');
  await assert.rejects(transform(files, goal, {
    verify: () => true, generate: { callLlm: () => { calls++; throw failure; } },
  }), (err) => err === failure);
  assert.equal(calls, 1);
});

for (const stage of ['before generation', 'generation', 'repair', 'verification']) {
  test('a single signal stops the transform during ' + stage, { timeout: 1500 }, async () => {
    const ctrl = new AbortController(), started = Promise.withResolvers();
    const prompts = [];
    let pendingSignal, verifications = 0;
    function hold(signal) {
      pendingSignal = signal;
      started.resolve();
      return new Promise(() => {});
    }
    const generate = generator(prompts);
    if (stage === 'before generation') ctrl.abort();
    if (stage === 'generation') generate.callLlm = ({ signal }) => hold(signal);
    generate.signal = new AbortController().signal;
    const result = transform(files, goal, {
      signal: ctrl.signal, generate,
      apply: {
        signal: new AbortController().signal, forceLlm: stage === 'repair',
        callLlmForApply: (_path, _old, _diff, _model, options) => hold(options.signal),
      },
      verify() { verifications++; return hold(); },
    });
    if (!ctrl.signal.aborted) {
      await started.promise;
      ctrl.abort();
    }
    await assert.rejects(result, { name: 'AbortError' });
    if (stage === 'generation' || stage === 'repair') assert.equal(pendingSignal.aborted, true);
    assert.equal(prompts.length, stage === 'repair' || stage === 'verification' ? 1 : 0);
    assert.equal(verifications, stage === 'verification' ? 1 : 0);
    assert.equal(files['n.json'], '0\n');
  });
}

test('verification cannot publish or retry a result after cancellation', async () => {
  for (const verdict of [true, 'try again']) {
    const ctrl = new AbortController(), prompts = [];
    await assert.rejects(transform(files, goal, {
      signal: ctrl.signal, generate: generator(prompts),
      verify() { ctrl.abort(); return verdict; },
    }), { name: 'AbortError' });
    assert.equal(prompts.length, 1);
  }
});
