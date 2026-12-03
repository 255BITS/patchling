/**
 * Mocked-LLM coverage for the NanoGPT smartapply cases, plus the
 * wrong-context safeguard: a model that copies stale context or drops lines
 * the diff did not remove must not win.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { smartapply, applyDiff, callLlmForApply, SmartApplyError } from '../src/index.js';
import { diffOutputViolatesIntent } from '../src/applydiff.js';
import { gradeSmartapplyCase } from './grade-smartapply-case.js';

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/smartapply-live-cases.json', import.meta.url), 'utf8'),
);

/**
 * The failure mode: emit the hunk's context and '+' lines and drop every
 * original line the hunk does not restate.
 *
 * @param {string} fileDiff
 * @returns {string}
 */
function corruptApply(fileDiff) {
  const out = [];
  let inHunk = false;
  for (const line of fileDiff.split('\n')) {
    if (line.replace(/^\s+/, '').startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('\\')) continue;
    if (line.startsWith('+')) out.push(line.slice(1));
    else if (line.startsWith('-')) continue;
    else if (line.startsWith(' ')) out.push(line.slice(1));
    else out.push(line);
  }
  return out.join('\n');
}

test('clean harness cases stay on the deterministic path', async () => {
  for (const c of cases.filter((c) => c.id.startsWith('clean_') ||
      ['sloppy_no_line_numbers', 'multi_file', 'new_file', 'delete_file'].includes(c.id))) {
    const result = await smartapply(c.diff, c.files, {
      callLlmForApply: () => assert.fail(`${c.id} called the model`),
    });
    assert.equal(gradeSmartapplyCase(result, c), '', c.id);
  }
});

async function assertRefused(c, modelOutput) {
  const files = { ...c.files };
  let calls = 0;
  await assert.rejects(smartapply(c.diff, files, {
    forceLlm: true,
    callLlmForApply: () => {
      calls++;
      return modelOutput;
    },
  }), SmartApplyError);
  assert.equal(calls, 1);
  assert.deepEqual(files, c.files);
}

for (const id of ['sloppy_wrong_context', 'sloppy_ellipsis', 'hard_moved_block']) {
  test(`${id}: refuses a model rewrite that echoes hunk context`, async () => {
    const c = cases.find((item) => item.id === id);
    await assertRefused(c, corruptApply(c.diff));
  });
}

test('wrong context: refuses a model that just echoes the original file', async () => {
  const c = cases.find((item) => item.id === 'sloppy_wrong_context');
  await assertRefused(c, c.files['cfg.py']);
});

test('wrong context: a model result that already respects +/- lines is kept', async () => {
  const c = cases.find((item) => item.id === 'sloppy_wrong_context');
  const good = "TIMEOUT = 30\nRETRIES = 5\nDEBUG = False\nNAME = 'svc'\n";
  const result = await smartapply(c.diff, c.files, {
    forceLlm: true,
    callLlmForApply: async () => good,
  });
  // stripThinkTags trims; the exact model text (not a rebuilt file) is kept.
  assert.equal(result['cfg.py'], good.trim());
});

test('refuses to write when the model corrupts the file and the diff cannot be anchored', async () => {
  const diff = [
    '--- a/f.py',
    '+++ b/f.py',
    '@@ -1,2 +1,2 @@',
    ' NOT_A_REAL_LINE',
    '-no_such_line',
    '+added',
  ].join('\n');
  const files = { 'f.py': 'alpha\nbeta\n' };
  await assert.rejects(
    () => smartapply(diff, files, {
      callLlmForApply: async () => 'NOT_A_REAL_LINE\nadded\n',
    }),
    /did not add or remove/,
  );
  assert.equal(files['f.py'], 'alpha\nbeta\n');
});

test('exact apply still refuses a hunk whose context does not match', () => {
  const c = cases.find((item) => item.id === 'sloppy_wrong_context');
  const local = applyDiff(c.files, c.diff);
  assert.equal(local.changed, false);
  assert.equal(local.files['cfg.py'], c.files['cfg.py']);
});

test('apply prompt tells the model that only +/- lines may change', async () => {
  let system = '';
  let user = '';
  await callLlmForApply('cfg.py', "TIMEOUT = 30\n", '@@ -1 +1 @@\n-RETRIES = 3\n+RETRIES = 5\n', 'test-model', {
    apiKey: 'sk-test',
    callLlm: async ({ messages }) => {
      system = messages[0].content;
      user = messages[1].content;
      return { choices: [{ message: { content: 'TIMEOUT = 30\n' } }] };
    },
  });
  assert.match(system, /ONLY the changed lines/);
  assert.match(system, /Never copy a context line/);
  assert.match(system, /must be preserved verbatim/);
  assert.match(user, /Apply only the '-' and '\+' lines/);
  assert.match(user, /RETRIES = 5/);
  assert.match(user, /Diff to apply/);
});

test('hard_moved_block: indent-shifted class method is accepted, not refused', async () => {
  const c = cases.find((item) => item.id === 'hard_moved_block');
  const original = c.files['calc.py'];
  // What every live model actually returns: the free function is the method,
  // the @@ header is past EOF, and the changed line keeps the file's indent.
  const corrected = original.replace(
    's += it.price * it.qty',
    "s += it.price * it.qty * (1 - getattr(it, 'discount', 0))",
  );
  assert.equal(diffOutputViolatesIntent(original, corrected, c.diff), false);
  const result = await smartapply(c.diff, c.files, {
    forceLlm: true,
    callLlmForApply: async () => corrected,
  });
  assert.equal(gradeSmartapplyCase(result, c), '');
  assert.ok(result['calc.py'].includes("            s += it.price * it.qty * (1 - getattr(it, 'discount', 0))"));
  assert.ok(result['calc.py'].includes('def total(self, items)'));
  assert.ok(!result['calc.py'].includes('def total(items)'));
  assert.equal(result['calc.py'], corrected.trim());
});

test('hard_moved_block: deleting unrelated lines is still a violation', async () => {
  const c = cases.find((item) => item.id === 'hard_moved_block');
  const original = c.files['calc.py'];
  const dropped = original
    .replace(
      's += it.price * it.qty',
      "s += it.price * it.qty * (1 - getattr(it, 'discount', 0))",
    )
    .replace(/\n\n    def clear\(self\):\n        self\.history = \[\]\n?$/, '\n');
  assert.ok(!dropped.includes('def clear(self)'), 'fixture drops the unrelated method');
  assert.equal(diffOutputViolatesIntent(original, dropped, c.diff), true);
  await assertRefused(c, dropped);
});

test('hard_moved_block: empty model output is still a violation', async () => {
  const c = cases.find((item) => item.id === 'hard_moved_block');
  const original = c.files['calc.py'];
  assert.equal(diffOutputViolatesIntent(original, '', c.diff), true);
  assert.equal(diffOutputViolatesIntent(original, '   \n', c.diff), true);
  await assertRefused(c, '');
});

test('refuses empty output when the diff cannot be anchored', async () => {
  const diff = [
    '--- a/f.py',
    '+++ b/f.py',
    '@@ -1,2 +1,2 @@',
    ' NOT_A_REAL_LINE',
    '-no_such_line',
    '+added',
  ].join('\n');
  const files = { 'f.py': 'alpha\nbeta\n' };
  await assert.rejects(
    () => smartapply(diff, files, { callLlmForApply: async () => '' }),
    /did not add or remove/,
  );
  assert.equal(files['f.py'], 'alpha\nbeta\n');
});

test('hard_drifted_js: an exact insertion into the real handler is kept', async () => {
  const c = cases.find((item) => item.id === 'hard_drifted_js');
  const original = c.files['server.js'];
  const insertion = [
    '  if (!user) {',
    "    return res.status(404).json({ error: 'not found' })",
    '  }',
  ].join('\n');
  const corrected = original.replace('  res.json(user);', `${insertion}\n  res.json(user);`);
  assert.equal(diffOutputViolatesIntent(original, corrected, c.diff), false);
  const result = await smartapply(c.diff, c.files, {
    forceLlm: true,
    callLlmForApply: async () => corrected,
  });
  assert.equal(gradeSmartapplyCase(result, c), '');
  assert.ok(result['server.js'].includes('await db.find(req.params.id)'));
  assert.ok(result['server.js'].includes("'/users/:id'"));
});

test('hard_renamed_fn: copying the diff\'s renamed function is not written over the file', async () => {
  const c = cases.find((item) => item.id === 'hard_renamed_fn');
  const original = c.files['svc.py'];
  const result = await smartapply(c.diff, c.files, {
    callLlmForApply: async (_path, _original, fileDiff) => corruptApply(fileDiff),
  });
  const got = result['svc.py'];
  assert.ok(got.includes('def fetch_user_record(uid, db):'));
  assert.ok(got.includes("log.warning('missing %s', uid)"));
  assert.ok(got.includes('def keep_me():'));
  assert.ok(got.includes("return 'kept'"));
  assert.ok(!got.includes('def get_user'));
  assert.ok(!got.includes('database.get'));
  assert.ok(got.includes('raise KeyError(uid)'));
  assert.ok(!got.includes('user_id'));
  assert.equal(c.files['svc.py'], original);
});

test('hard_renamed_fn: diff identifiers are rewritten onto the file without a model call', async () => {
  const c = cases.find((item) => item.id === 'hard_renamed_fn');
  const original = c.files['svc.py'];
  let calls = 0;
  const result = await smartapply(c.diff, c.files, {
    callLlmForApply: async () => {
      calls += 1;
      return 'def get_user(user_id, database):\n    raise KeyError(user_id)\n';
    },
  });
  assert.equal(calls, 0);
  assert.equal(gradeSmartapplyCase(result, c), '');
  assert.equal(
    result['svc.py'],
    original.replace('        return None\n', '        raise KeyError(uid)\n'),
  );
  assert.equal(c.files['svc.py'], original);
});

test('hard_renamed_fn: refuses a forced model rewrite that uses the stale identifier', async () => {
  const c = cases.find((item) => item.id === 'hard_renamed_fn');
  const verbatim = c.files['svc.py'].replace('        return None\n', '        raise KeyError(user_id)\n');
  await assertRefused(c, verbatim);
});
