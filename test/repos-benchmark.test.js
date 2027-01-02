/** The real-repository benchmark. Runs offline: no container, no network, no key. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ceilingUsd, createBudget, createClient, createReplay } from '../benchmark/repos/client.js';
import { fakeSend, scripts } from '../benchmark/repos/fake.js';
import { interval, report } from '../benchmark/repos/report.js';
import { main, runSuite } from '../benchmark/repos/run.js';
import { containerArguments, findEngine, probeProblems, readReport, runTests, tar } from '../benchmark/repos/sandbox.js';
import { checkEdit, judge, modes } from '../benchmark/repos/trial.js';
import proofs from '../benchmark/repos/proof.json' with { type: 'json' };
import tasks from '../benchmark/repos/tasks.json' with { type: 'json' };

// A developer's real key must not reach a test.
delete process.env.NANOGPT_API_KEY;
const scratch = mkdtempSync(join(tmpdir(), 'patchling-repos-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const noSend = async () => assert.fail('a request was sent');
const noSandbox = async () => assert.fail('a container was started');

test('every task is pinned, licensed and proven', () => {
  assert.equal(new Set(tasks.map(task => task.repository)).size, tasks.length, 'one task per project');
  assert.deepEqual(Object.keys(proofs), tasks.map(task => task.id));
  for (const task of tasks) {
    for (const commit of [task.base, task.reference]) assert.match(commit, /^[0-9a-f]{40}$/, task.id);
    assert.ok(['MIT', 'BSD-3-Clause', 'ISC', 'Apache-2.0'].includes(task.license.spdx) && task.license.notice, task.id);
    assert.ok(task.goal.length > 100 && !/```|^[+-]{3} /m.test(task.goal), `${task.id}: the goal is plain English`);
    assert.ok(task.visible.length && task.tests.length && !task.visible.some(path => task.tests.includes(path)), task.id);
    for (const path of [...task.visible, ...task.tests]) assert.ok(!/^\/|(^|\/)\.\.?(\/|$)|\\/.test(path), path);
    const proof = proofs[task.id];
    assert.ok(proof.failToPass.length && proof.failedBefore >= proof.failToPass.length && proof.passed > proof.passedBefore, task.id);
    assert.deepEqual(Object.keys(proof.visibleBytes), task.visible);
    assert.deepEqual(Object.keys(proof.hunks), task.visible);
    assert.ok(Object.values(proof.hunks).some(Boolean), task.id);
  }
});

test('the container gets no network, folder, privilege or secret', () => {
  process.env.NANOGPT_API_KEY = 'canary';
  const args = containerArguments('node', 'name', 'true').join(' ');
  delete process.env.NANOGPT_API_KEY;
  for (const part of ['--network none', '--read-only', '--cap-drop ALL', 'no-new-privileges', '--user 65534:65534', '--pids-limit', '--memory 1g', '--env HTTPS_PROXY= ']) {
    assert.ok(args.includes(part), part);
  }
  assert.doesNotMatch(args, /canary|(^| )(-v|--volume|--mount|--env-file|--privileged|--device)\b/);
});

test('without a working engine the benchmark refuses', async () => {
  const asked = [];
  await assert.rejects(findEngine(async engine => { asked.push(engine); throw new Error('not installed'); }), /never runs outside a container/);
  assert.deepEqual(asked, ['docker', 'podman']);
  assert.equal(await findEngine(async engine => ({ status: engine === 'podman' ? 0 : 1 })), 'podman');
});

test('the probe notices a container that is not isolated', () => {
  const output = ({ user = '65534', net = 'lo', mount = '/work', env = 'HOME=/tmp', rest = '' } = {}) =>
    `${user}\n---\n${net}\n---\n/\n/proc\n/dev/shm\n${mount}\n/etc/hosts\n---\n${env}\n---\n${rest}`;
  assert.deepEqual(probeProblems(output()), []);
  assert.deepEqual(probeProblems(output({ user: '0' })), ['unexpected user']);
  assert.deepEqual(probeProblems(output({ net: 'eth0\nlo' })), ['network interface']);
  assert.deepEqual(probeProblems(output({ mount: '/home/me' })), ['host folder']);
  assert.deepEqual(probeProblems(output({ env: 'NANOGPT_API_KEY=x' })), ['secret in the environment']);
  assert.deepEqual(probeProblems(output({ rest: 'writable\n' })), ['writable or private files']);
  assert.ok(probeProblems('').length >= 4);
});

test('the archive keeps contents, modes and long paths', () => {
  const long = 'a'.repeat(60) + '/' + 'b'.repeat(60) + '/file.txt';
  const files = new Map([['run.sh', { content: '#!/bin/sh\n', executable: true }], [long, { content: 'é\n'.repeat(400) }], ['empty', { content: '' }]]);
  assert.equal(spawnSync('tar', ['-x', '-f', '-', '-C', scratch], { input: tar(files) }).status, 0);
  for (const [path, { content }] of files) assert.equal(readFileSync(join(scratch, path), 'utf8'), content);
  assert.throws(() => tar(new Map([['c'.repeat(101), { content: '' }]])), /too long/);
});

test('reports from pytest and node:test give test names', () => {
  const pytest = '<testsuites name="pytest tests"><testsuite name="pytest" tests="4"><testcase classname="tests.test_a" name="test_one[a &lt; b]" time="0.1" />'
    + '<testcase classname="tests.test_a" name="test_two"><failure message="x &gt; y">&lt;testcase name="fake"/&gt;</failure></testcase>'
    + '<testcase classname="tests.test_a" name="test_three"><skipped message="no"/></testcase><testcase classname="" name="tests.test_b"><error message="import"/></testcase></testsuite></testsuites>';
  assert.deepEqual(readReport(pytest), { passed: ['tests.test_a > test_one[a < b]'], failed: ['tests.test_a > test_two', 'tests.test_b'] });
  const node = '<testsuites>\n<testsuite name="outer"><testsuite name="inner"><testcase name="a" time="1" classname="test"/></testsuite>'
    + '<testcase name="b" classname="test" failure="x"><failure type="e" message="m">text</failure></testcase></testsuite><testcase name="c" classname="test"/></testsuites>';
  assert.deepEqual(readReport(node), { passed: ['c', 'outer > inner > a'], failed: ['outer > b'] });
});

test('a forged report cannot freeze or stop the runner', () => {
  const size = 8e6, fill = text => text.repeat(size / text.length);
  const started = performance.now();
  for (const report of [fill('<testcase a '), fill('<testcase a="'), '<testcase "' + fill('<testcase a '), '<testcase ' + fill('""') + '>',
    fill('<testsuite name="x">') + fill('<testcase name="y"/>'), `<testsuite name="${fill('x')}">` + fill('<testcase name="y"/>')]) {
    assert.deepEqual(readReport(report), { passed: [], failed: [] }, report.slice(0, 40));
  }
  // The old pattern needed a minute for half a megabyte. This is 64 MB.
  assert.ok(performance.now() - started < 30_000);
  assert.deepEqual(readReport('</testcase></testsuite></testsuite><testcase name="a"/>'), { passed: ['a'], failed: [] });
});

test('no exit status of the tests looks like a failure of the engine', async () => {
  // Stands in for the engine: runs only the script of the container, in the scratch folder.
  const engine = join(scratch, 'engine');
  writeFileSync(engine, `#!/bin/sh\nwhile [ "$1" != -c ]; do shift; done\nscript=$(printf %s "$2" | sed 's#/tmp/#${scratch}/#g')\nshift 2\ncd '${scratch}' && exec sh -c "$script" "$@"\n`, { mode: 0o755 });
  for (const [status, exit] of [[0, 0], [1, 1], [125, 1]]) {
    const result = await runTests(engine, { language: 'python', command: ['sh', '-c', `exit ${status}`] }, new Map());
    assert.deepEqual([result.exit, result.stopped], [exit, null], `status ${status}`);
  }
  writeFileSync(engine, '#!/bin/sh\necho no such image >&2\nexit 125\n');
  await assert.rejects(runTests(engine, { language: 'python', command: ['true'] }, new Map()), /could not start the container: no such image/);
});

test('only the chosen tests passing counts as a pass', () => {
  const proof = { failToPass: ['new'], passed: 2 };
  const good = { exit: 0, stopped: null, passed: ['new', 'old'], failed: [] };
  assert.equal(judge(good, proof), null);
  // Code that ends the process early reports success without running the tests.
  assert.match(judge({ ...good, passed: ['a.test.js'] }, proof), /did not run/);
  assert.match(judge({ ...good, passed: ['new'] }, proof), /only 1 of 2/);
  assert.match(judge({ ...good, failed: ['old'] }, proof), /1 tests failed/);
  assert.match(judge({ ...good, exit: 1 }, proof), /ended with 1/);
  assert.match(judge({ ...good, stopped: 'timeout' }, proof), /timeout/);
});

const prices = { 'some/model': { input: 1, output: 10 } };
const messages = [{ role: 'user', content: 'x'.repeat(1000) }];
const options = { model: 'some/model', messages, maxTokens: 1000 };
const reply = (body = {}, status = 200) => Response.json({
  choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 100, cost: 0.0013, currency: 'USD' }, ...body,
}, { status });

function client(maxUsd, send) {
  const budget = createBudget(maxUsd), replies = [], calls = [], sent = [];
  const request = createClient({ prices, budget, apiKey: 'secret-key', record: row => replies.push(row), send: async (...args) => { sent.push(args); return send(...args); } });
  return { budget, replies, calls, sent, ask: (changes = {}) => request({ ...options, ...changes }, { task: { id: 't' }, stage: 'generate', calls }) };
}

test('the cap is enforced before a request and real costs replace reservations', async () => {
  const limit = ceilingUsd(prices['some/model'], messages, 1000);
  assert.ok(limit > (1000 * 1 + 1000 * 10) / 1e6, 'the limit covers one token per byte and the full output');

  const tooSmall = client(limit * 0.99, noSend);
  await assert.rejects(tooSmall.ask(), /The next request could cost/);
  assert.deepEqual([tooSmall.sent.length, tooSmall.replies.length, tooSmall.budget.committedUsd], [0, 0, 0]);

  const enough = client(limit * 1.5, async () => reply());
  await enough.ask();
  assert.ok(Math.abs(enough.budget.committedUsd - 0.0013) < 1e-12);
  await enough.ask();
  assert.equal(enough.sent.length, 2, 'the unused part of a reservation is free again');
  const [, init] = enough.sent[0];
  const body = JSON.parse(init.body);
  assert.deepEqual([body.max_tokens, body.include_usage, body.provider], [1000, true, { sort: 'none' }]);
  assert.equal(init.redirect, 'error');
});

test('the exact charge counts against the cap, and a margin or the reservation without one', async () => {
  const tokens = { prompt_tokens: 300, completion_tokens: 100 }, none = { prompt_tokens: 0, completion_tokens: 0 };
  const list = 0.0013, margin = 1.2 * list, reserved = ceilingUsd(prices['some/model'], messages, 1000);
  const estimate = amount => ({ x_nanogpt_pricing: { currency: 'USD', amount, cost: amount, isEstimate: true } });
  for (const [name, body, expected] of [
    ['a charge above list price', { usage: { ...tokens, cost: 0.0015, currency: 'USD' } }, 0.0015],
    ['a lower estimate next to it', { usage: { ...tokens, cost: 0.0015, currency: 'USD' }, ...estimate(list) }, 0.0015],
    ['a higher estimate next to it', { usage: { ...tokens, cost: 0.0015, currency: 'USD' }, ...estimate(0.002) }, 0.002],
    ['a charge below list price', { usage: { ...tokens, cost: 0.001, currency: 'USD' } }, list],
    ['a charge without a currency', { usage: { ...tokens, cost: 0.002 } }, 0.002],
    ['a charge without tokens', { usage: { ...none, cost: 0.0015, currency: 'USD' } }, 0.0015],
    ['no charge', { usage: tokens }, margin],
    ['only an estimate', { usage: tokens, ...estimate(list) }, margin],
    ['a charge in Nano', { usage: { ...tokens, cost: 0.0001, currency: 'XNO' } }, margin],
    ['zero tokens and no charge', { usage: none }, reserved],
    ['zero tokens and a charge of zero', { usage: { ...none, cost: 0, currency: 'USD' } }, reserved],
    ['zero output tokens and no charge', { usage: { ...tokens, completion_tokens: 0 } }, reserved],
    ['no usage', { usage: undefined }, reserved],
  ]) {
    const { ask, budget, replies } = client(1, async () => reply(body));
    await ask();
    for (const counted of [budget.committedUsd, replies[0].countedUsd]) {
      assert.ok(Math.abs(counted - expected) < 1e-12, `${name}: ${counted} instead of ${expected}`);
    }
  }
});

test('real charges stay under the cap with the largest surcharge, whatever the replies report', async () => {
  const cap = 0.2;
  for (const report of [cost => ({ cost, currency: 'USD' }), () => ({}), () => ({ prompt_tokens: 0, completion_tokens: 0 })]) {
    let charged = 0;
    const { ask } = client(cap, async () => {
      const cost = 1.2 * (300 * 1 + 1000 * 10) / 1e6;
      charged += cost;
      return reply({ usage: { prompt_tokens: 300, completion_tokens: 1000, ...report(cost) } });
    });
    await assert.rejects(async () => { for (let count = 0; count < 100; count++) await ask(); }, /The next request could cost/);
    assert.ok(charged > cap / 2 && charged <= cap, `${charged} of ${cap}`);
  }
});

test('unknown prices, missing limits and lost replies cannot lead to unbounded spending', async () => {
  for (const changes of [{ model: 'other/model' }, { model: 'constructor' }, { maxTokens: null }, { maxTokens: 0.5 }]) {
    const { ask, sent } = client(100, noSend);
    await assert.rejects(ask(changes), { name: 'Error' });
    assert.equal(sent.length, 0);
  }
  const limit = ceilingUsd(prices['some/model'], messages, 1000);
  for (const send of [async () => { throw new Error('connection lost'); }, async () => new Response('bad gateway', { status: 502 })]) {
    const lost = client(limit * 1.5, send);
    await assert.rejects(lost.ask());
    assert.equal(lost.sent.length, 1, 'no retry');
    assert.equal(lost.budget.committedUsd, limit, 'an unknown cost stays reserved');
    await assert.rejects(lost.ask(), /The next request could cost/);
  }
  const surprise = client(100, async () => reply({ x_nanogpt_pricing: { currency: 'USD', amount: 5 } }));
  await assert.rejects(surprise.ask(), /more than its limit/);
  assert.equal(surprise.replies.length, 1, 'the paid reply is kept');
  for (const maxUsd of [0, -1, NaN, Infinity]) assert.throws(() => createBudget(maxUsd));
});

test('recorded replies hold the raw body without the key', async () => {
  const { ask, replies } = client(1, async () => reply({ echo: 'secret-key' }));
  await ask();
  assert.equal(JSON.parse(replies[0].body).echo, '[key]');
  assert.doesNotMatch(JSON.stringify(replies), /secret-key/);
});

test('run prints an estimate and sends nothing unless it is told to pay', async () => {
  const lines = [];
  const io = { log: line => lines.push(line), send: noSend, sandbox: noSandbox };
  await main(['run', '--model', 'tencent/hy4-flash', '--model', 'openai/gpt-6.3-astra'], io);
  assert.match(lines.join('\n'), /tencent\/hy4-flash: likely \$0\.0\d+ .*\$\d\.\d+ if every hunk needs a repair/);
  assert.match(lines.at(-1), /Dry run\. Nothing was sent/);

  const live = ['run', '--model', 'tencent/hy4-flash', '--live'];
  await assert.rejects(main(live, io), /needs --max-usd/);
  await assert.rejects(main([...live, '--max-usd', '0'], io), /needs --max-usd/);
  await assert.rejects(main([...live, '--max-usd', '1'], io), /needs --out/);
  await assert.rejects(main([...live, '--max-usd', '1', '--out', join(scratch, 'run')], io), /Set NANOGPT_API_KEY/);
  await assert.rejects(main(['run'], io), /Choose a --model/);
  await assert.rejects(main(['run', '--model', 'unknown/model'], io), /Unknown model/);
  await assert.rejects(main(['check', '--live'], io), /Usage/);
  await assert.rejects(main(['run', '--model', 'tencent/hy4-flash', '--max-tokens', '1e99'], io), /positive whole number/);
});

test('a live run stops if the catalog has no price for the model', async t => {
  process.env.NANOGPT_API_KEY = 'canary';
  t.after(() => { delete process.env.NANOGPT_API_KEY; });
  const sent = [];
  const send = async (url, init) => { sent.push([url, JSON.stringify(init)]); return Response.json({ data: [] }); };
  const args = ['run', '--model', 'tencent/hy4-flash', '--live', '--max-usd', '1', '--out', join(scratch, 'run')];
  await assert.rejects(main(args, { log() {}, send, sandbox: noSandbox }), /no usable price/);
  assert.deepEqual(sent.map(([url]) => url), ['https://nano-gpt.com/api/v1/models?detailed=true']);
  assert.doesNotMatch(sent[0][1], /canary/);
});

// A small project whose tests pass once total() adds and the file keeps its last line.
const before = ['export function total(a, b) {', '  const first = Number(a);', '  const second = Number(b);', '  return first - second;', '}', '', 'export const name = "sum";', ''].join('\n');
const fixed = before.replace('first - second', 'first + second');
const task = { id: 'sum', language: 'node', goal: 'Make total add its numbers.', visible: ['src/sum.js'], tests: ['test/sum.test.js'] };
const source = {
  visible: { 'src/sum.js': before }, after: { 'src/sum.js': fixed },
  before: new Map(Object.entries({ 'src/sum.js': before, 'src/hidden.js': '1\n', 'test/sum.test.js': 'reference tests\n' }).map(([path, text]) => [path, { content: Buffer.from(text), executable: false }])),
  patch: 'diff --git a/src/sum.js b/src/sum.js\n--- a/src/sum.js\n+++ b/src/sum.js\n@@ -1,5 +1,5 @@\n export function total(a, b) {\n   const first = Number(a);\n   const second = Number(b);\n-  return first - second;\n+  return first + second;\n }\n',
};
const proof = { sum: { failToPass: ['adds'], passed: 2 } };
const fakeTest = async (_, tree) => {
  assert.equal(tree.get('test/sum.test.js').content.toString(), 'reference tests\n');
  const adds = tree.get('src/sum.js')?.content.toString().includes('first + second');
  return { exit: adds ? 0 : 1, stopped: null, passed: adds ? ['adds', 'exports'] : ['exports'], failed: adds ? [] : ['adds'], log: '', ms: 1 };
};
const suite = { tasks: [task], sources: new Map([['sum', source]]), proofs: proof, chosen: Object.keys(modes), maxTokens: 1000, test: fakeTest };

async function scripted(send, settings = {}) {
  const replies = [];
  const request = createClient({ prices: { m: { input: 1, output: 1 } }, budget: createBudget(1), apiKey: 'offline', record: row => replies.push(row), send });
  const rows = await runSuite({ kind: 'scripted', ...suite, models: ['m'], request, ...settings });
  return { rows, replies, outcomes: Object.fromEntries(rows.filter(row => row.type === 'trial').map(row => [row.mode, row.outcome])) };
}
const answer = content => async () => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const diffAnswer = diff => answer('```diff\n' + diff + '```');

test('scripted models reach every outcome, and replaying them gives the same rows', async () => {
  const all = outcome => ({ anchored: outcome, 'smartapply-offline': outcome, 'smartapply-repair': outcome });
  const expected = { reference: all('pass'), wrong: all('fail'), refusal: all('no_diff'), cut: all('no_diff') };
  for (const name of Object.keys(scripts)) {
    const { rows, replies, outcomes } = await scripted(fakeSend(name, suite.sources));
    if (expected[name]) assert.deepEqual(outcomes, expected[name], name);
    assert.equal(outcomes['smartapply-repair'], name === 'stale' ? 'pass' : outcomes['smartapply-offline'], name);
    assert.ok(rows.at(-1).complete);
    const again = await runSuite({ kind: 'replay', ...suite, models: ['m'], request: createReplay(replies) });
    const stable = list => list.filter(row => row.type === 'trial').map(({ ms, ...row }) => row);
    assert.deepEqual(stable(again), stable(rows), name);
  }
});

test('a stale diff is refused offline and repaired with one more paid call', async () => {
  const stale = source.patch.replace('const first = Number(a);', 'const first = parse(a);').replace('const second = Number(b);', 'const second = parse(b);')
    .replace('-  return first - second;', '-  return first - second - 0;');
  const { rows, outcomes } = await scripted(async (url, init, { stage }) => (stage === 'repair' ? answer(fixed) : diffAnswer(stale))());
  assert.equal(outcomes.anchored, 'refused');
  assert.equal(outcomes['smartapply-offline'], 'refused');
  const [, offline, repair] = rows.filter(row => row.type === 'trial');
  assert.equal(offline.reason, 'needs a model');
  assert.deepEqual([offline.calls, repair.calls, repair.repairs], [1, 2, 1]);
  assert.ok(repair.usd > offline.usd);
});

test('a replay without a recorded reply is an error, not a failure of the model', async () => {
  const rows = await runSuite({ kind: 'replay', ...suite, models: ['m'], request: createReplay([]) });
  assert.deepEqual(rows.filter(row => row.type === 'trial').map(row => [row.outcome, row.reason]), Array(3).fill(['error', 'no recorded reply']));
});

test('a model cannot replace the tests or a file it was not shown', async () => {
  const create = path => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+replaced\n`;
  const replaced = await scripted(diffAnswer(source.patch + create('test/sum.test.js')));
  assert.equal(replaced.outcomes.anchored, 'pass');
  const hidden = await scripted(diffAnswer(source.patch + create('src/hidden.js')));
  assert.equal(hidden.outcomes.anchored, 'fail');
  assert.match(hidden.rows.find(row => row.type === 'trial').reason, /src\/hidden\.js, which the model did not see/);
  // A path that cannot be unpacked fails its trial. It does not end the run.
  for (const path of ['src', 'src/hidden.js/inner.js', 'd/'.repeat(90) + 'file.js', 'n'.repeat(101)]) {
    const { rows } = await scripted(diffAnswer(source.patch + create(path)));
    assert.ok(rows.at(-1).complete, path);
    for (const row of rows.filter(entry => entry.type === 'trial')) {
      assert.ok(['fail', 'refused', 'wrong_edit'].includes(row.outcome) && !row.tests, `${path} ${row.mode}: ${row.outcome} ${row.reason}`);
    }
  }
});

test('a reached cap or a rejected key ends the run and keeps its rows', async () => {
  const limited = createClient({ prices: { m: { input: 1, output: 1 } }, budget: createBudget(1e-6), apiKey: 'offline', record() {}, send: noSend });
  const rows = await runSuite({ kind: 'live', ...suite, models: ['m'], request: limited });
  assert.deepEqual(rows.map(row => row.type), ['run', 'end']);
  assert.match(rows.at(-1).reason, /The next request could cost/);
  assert.match(report(rows), /\| 0 \| 0 \| 0 \| 0 \| 0 \| 1 \| 0%[^]*Incomplete run/);
  const rejected = await scripted(async () => new Response('no', { status: 401 }));
  assert.equal(rejected.rows.at(-1).complete, false);
});

test('the edit check separates proven, plausible and wrong edits', () => {
  const files = { 'src/sum.js': before };
  assert.equal(checkEdit(source.patch, files, { 'src/sum.js': fixed }).check, 'git');
  assert.equal(checkEdit(source.patch, files, { 'src/sum.js': fixed + '// extra\n' }).check, 'wrong');
  assert.equal(checkEdit(source.patch, files, files).check, 'wrong');
  // Git cannot place this one, so only the changed lines are compared.
  const stale = source.patch.replace('Number(a)', 'parse(a)');
  assert.equal(checkEdit(stale, files, { 'src/sum.js': fixed }).check, 'lines');
  assert.equal(checkEdit(stale, files, files).check, 'wrong');
  assert.equal(checkEdit(stale, files, { 'src/sum.js': fixed.replace('  const second = Number(b);\n', '') }).check, 'wrong');
  assert.equal(checkEdit(stale, files, { 'src/sum.js': before.replace('first - second', 'first + other') }).check, 'adapted');
  assert.equal(checkEdit('<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n', files, files).check, 'unchecked');
  // The diff removes a line that the file never had. Git decides about the rest.
  const invented = source.patch.replace('-  return first - second;\n', '-  return first - second;\n-  // The caller rounds it.\n');
  assert.equal(checkEdit(invented, files, { 'src/sum.js': fixed }).check, 'adapted');
  assert.equal(checkEdit(invented, files, files).check, 'wrong');
  assert.equal(checkEdit(invented, files, { 'src/sum.js': fixed + '// extra\n' }).check, 'wrong');
  assert.equal(checkEdit(invented, files, { 'src/sum.js': fixed }, { verbatim: true }).check, 'wrong');
  // Here the line exists in another form, and the result still has it.
  const drifted = source.patch.replace('-  return first - second;', '-  return subtract(first, second);');
  assert.equal(checkEdit(drifted, files, { 'src/sum.js': before.replace('  return first - second;\n', '  return first - second;\n  return first + second;\n') }).check, 'wrong');
  // A tool that never adapts a diff has no excuse for other lines.
  assert.equal(checkEdit(stale, files, { 'src/sum.js': fixed }, { verbatim: true }).check, 'lines');
  assert.equal(checkEdit(stale, files, { 'src/sum.js': before.replace('first - second', 'first + other') }, { verbatim: true }).check, 'wrong');
});

test('the edit check accepts right edits in envelopes and repeated diffs', async () => {
  const update = '*** Update File: src/sum.js\n@@\n   const second = Number(b);\n-  return first - second;\n+  return first + second;\n }\n';
  const add = '*** Add File: src/new.js\n+export const one = 1;\n+export const two = 2;\n';
  const files = { 'src/sum.js': before, 'src/old.js': 'old\n' };
  for (const parts of [add + update, update + add, update.replace('@@\n', '') + add, '*** Delete File: src/old.js\n' + update, update + '*** Delete File: src/old.js\n']) {
    const patch = `*** Begin Patch\n${parts}*** End Patch\n`;
    const after = await modes.anchored(patch, files);
    assert.equal(after['src/sum.js'], fixed);
    assert.equal(checkEdit(patch, files, after, { verbatim: true }).check, 'lines', parts);
    assert.equal(checkEdit(patch, files, { ...after, 'src/sum.js': before }).check, 'wrong', parts);
    assert.equal(checkEdit(patch, files, { ...files, 'src/sum.js': fixed }).check, 'wrong', parts);
  }
  for (const between of ['', '```\nAgain:\n```diff\n']) {
    const { rows, outcomes } = await scripted(diffAnswer(source.patch + between + source.patch));
    assert.equal(outcomes.anchored, 'pass');
    const { diff } = rows.find(row => row.type === 'generation');
    assert.equal(checkEdit(diff, files, { ...files, 'src/sum.js': fixed }).check, 'git');
    assert.equal(checkEdit(diff, files, files).check, 'wrong');
  }
});

test('a tool that reports success for a wrong edit scores wrong_edit', async t => {
  const original = modes.anchored;
  modes.anchored = async (diff, files) => ({ ...files }); // Claims success and changes nothing.
  t.after(() => { modes.anchored = original; });
  const { rows, outcomes } = await scripted(fakeSend('reference', suite.sources));
  assert.deepEqual(outcomes, { anchored: 'wrong_edit', 'smartapply-offline': 'pass', 'smartapply-repair': 'pass' });
  assert.ok(rows.filter(row => row.type === 'trial').every(row => row.disagrees));
});

test('changed lines that differ from the diff are a wrong edit by applyAnchored and listed for smartapply', async t => {
  const original = { ...modes };
  const stale = source.patch.replace('Number(a)', 'parse(a)');
  for (const mode of Object.keys(modes)) modes[mode] = async (diff, files) => ({ ...files, 'src/sum.js': before.replace('first - second', 'first + other') });
  t.after(() => Object.assign(modes, original));
  const { rows, outcomes } = await scripted(diffAnswer(stale));
  assert.deepEqual(outcomes, { anchored: 'wrong_edit', 'smartapply-offline': 'fail', 'smartapply-repair': 'fail' });
  assert.match(report(rows), /Check by hand, some changed lines differ from the diff: m smartapply-offline sum \(fail\), m smartapply-repair sum \(fail\)\./);
});

test('the report counts every planned task and gives an honest interval', () => {
  const [low, high] = interval(12, 12);
  assert.ok(low > 0.7 && low < 0.8 && high === 1);
  assert.throws(() => report([{ type: 'trial' }]), /not a run journal/);
});

test('the sandbox module offers no way to run tests without an engine', async () => {
  await assert.rejects(runTests('/nonexistent/engine', { ...tasks[0] }, new Map()), /ENOENT/);
});
