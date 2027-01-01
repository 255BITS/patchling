import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { buildEnvironment, generateDiff } from '../../src/index.js';
import { BudgetError, createBudget, createClient, createReplay, currentPrices, estimate } from './client.js';
import { fakeSend, scripts } from './fake.js';
import { report } from './report.js';
import { buildImage, findEngine, probe, runTests, SandboxError } from './sandbox.js';
import { defaultCache, fetchSource, loadSource } from './source.js';
import { generate, modes, trials } from './trial.js';

const usage = `Usage: node benchmark/repos/run.js COMMAND
  prepare                    download the pinned sources and build the two images
  validate [--write]         run every task before and after its reference change, twice
  check                      run the whole benchmark with scripted replies, free
  run --model ID             print the cost estimate and stop
  run --model ID --live --max-usd N --out DIR
                             send paid requests with NANOGPT_API_KEY
  replay DIR --out DIR       apply and test recorded replies again, free
  report DIR                 print the table of a run
Options: --task ID, --model ID and --mode NAME can be repeated. --max-tokens N (default 16384). --cache DIR`;

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const readLines = file => readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
const suiteSha256 = createHash('sha256').update(readFileSync(new URL('tasks.json', import.meta.url))).digest('hex');

/** Find an engine, check its isolation for each language in use and return the function that runs tests. */
async function openSandbox(tasks) {
  const engine = await findEngine();
  for (const language of new Set(tasks.map(task => task.language))) {
    await buildImage(engine, language);
    await probe(engine, language);
  }
  return (task, files) => runTests(engine, task, files);
}

/** Write rows as they happen, so a stopped run keeps what it paid for. Existing results are never replaced. */
function openJournal(directory) {
  mkdirSync(directory, { recursive: true });
  const files = { trials: join(directory, 'trials.jsonl'), replies: join(directory, 'replies.jsonl') };
  for (const file of Object.values(files)) writeFileSync(file, '', { flag: 'wx' });
  return Object.fromEntries(Object.entries(files).map(([name, file]) => [name, row => appendFileSync(file, JSON.stringify(row) + '\n')]));
}

/**
 * Run every model on every task. The caller supplies the client, the sandbox and the journal.
 * @returns {Promise<object[]>} the journal
 */
export async function runSuite({ kind, tasks, sources, proofs, models, chosen, maxTokens, request, test, write = () => {}, details = {} }) {
  const rows = [];
  const add = row => { rows.push(row); write(row); };
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8' }).trim();
  add({ type: 'run', schema: 1, kind, startedAt: new Date().toISOString(), patchling: version, revision, suiteSha256,
    tasks: tasks.map(task => task.id), models, modes: chosen, maxTokens, ...details });
  let failure = null;
  try {
    for (const task of tasks) {
      for (const model of models) {
        const settings = { model, maxTokens, request };
        const generation = await generate(task, sources.get(task.id), settings);
        add({ type: 'generation', task: task.id, model, outcome: generation.outcome ?? 'diff', reason: generation.reason, calls: generation.calls, diff: generation.diff });
        for (const row of await trials(task, sources.get(task.id), generation, { ...settings, chosen, proof: proofs[task.id], test })) add(row);
      }
    }
  } catch (error) {
    failure = error;
  }
  add({ type: 'end', complete: !failure, reason: failure?.message ?? null });
  return rows;
}

const countHunks = (patch, path) => patch.split(/^(?=diff --git )/m)
  .find(section => section.includes(`\n+++ b/${path}\n`))?.match(/^@@ /gm).length ?? 0;

/** Run the tests before and after the reference change, and see what Patchling makes of its diff. */
async function prove(task, source, test) {
  const problems = [];
  const other = source.changed.filter(path => !task.visible.includes(path) && !task.tests.includes(path) && !/\.(md|rst)$/.test(path));
  if (other.length) problems.push(`the reference change also touches ${other.join(', ')}`);
  if (!source.before.get(task.license.file)?.content.includes(task.license.notice)) problems.push(`${task.license.file} does not hold the license notice`);
  // A refusal is a result to record, not a reason to drop the task. That would favor Patchling.
  const refusesReference = {};
  for (const mode of ['anchored', 'smartapply-offline']) {
    try {
      const files = await modes[mode](source.patch, source.visible, { model: 'none' });
      if (!isDeepStrictEqual(files, source.after)) problems.push(`${mode} turns the reference diff into other files`);
    } catch (error) {
      refusesReference[mode] = error.code ?? 'needs a model';
    }
  }
  const changed = new Map(source.before);
  for (const [path, content] of Object.entries(source.after)) changed.set(path, { ...changed.get(path), content: Buffer.from(content) });
  const before = [], after = [];
  for (let round = 0; round < 2; round++) {
    before.push(await test(task, source.before));
    after.push(await test(task, changed));
  }
  const names = run => [run.exit, run.stopped, run.passed, run.failed];
  if (!isDeepStrictEqual(names(before[0]), names(before[1])) || !isDeepStrictEqual(names(after[0]), names(after[1]))) problems.push('two runs gave different results');
  const failToPass = after[0].passed.filter(name => before[0].failed.includes(name));
  if (!failToPass.length) problems.push('no test fails before and passes after');
  if (before[0].exit === 0) problems.push('the tests pass before the change');
  if (after[0].exit !== 0 || after[0].failed.length) problems.push('the tests fail after the change');
  if (before[0].passed.some(name => !after[0].passed.includes(name))) problems.push('a test stops passing after the change');
  let promptBytes = 0;
  await generateDiff(buildEnvironment(source.visible), task.goal, {
    callLlm: async ({ messages }) => {
      promptBytes = Buffer.byteLength(JSON.stringify(messages));
      return { choices: [{ message: { content: '' } }] };
    },
  });
  return { problems, proof: {
    failToPass, failedBefore: before[0].failed.length, passedBefore: before[0].passed.length, passed: after[0].passed.length,
    seconds: Math.ceil(Math.max(...[...before, ...after].map(run => run.ms)) / 1000),
    refusesReference, promptBytes, patchBytes: Buffer.byteLength(source.patch),
    visibleBytes: Object.fromEntries(Object.entries(source.visible).map(([path, text]) => [path, Buffer.byteLength(text)])),
    hunks: Object.fromEntries(task.visible.map(path => [path, countHunks(source.patch, path)])),
  } };
}

/** Options that decide what may be paid are checked before anything else happens. */
function liveOptions(values) {
  const maxUsd = Number(values['max-usd']);
  if (values['max-usd'] === undefined || !Number.isFinite(maxUsd) || maxUsd <= 0) throw new BudgetError('--live needs --max-usd with a positive amount.');
  if (!values.out) throw new BudgetError('--live needs --out with a new folder for the replies.');
  if (!process.env.NANOGPT_API_KEY?.trim()) throw new BudgetError('Set NANOGPT_API_KEY for a live run.');
  return { maxUsd, apiKey: process.env.NANOGPT_API_KEY.trim() };
}

export async function main(args, { log = console.log, send = fetch, sandbox = openSandbox } = {}) {
  const { positionals: [command, folder, ...rest], values } = parseArgs({ args, allowPositionals: true, options: {
    task: { type: 'string', multiple: true }, model: { type: 'string', multiple: true }, mode: { type: 'string', multiple: true },
    'max-tokens': { type: 'string', default: '16384' }, 'max-usd': { type: 'string' }, out: { type: 'string' },
    cache: { type: 'string', default: defaultCache }, live: { type: 'boolean', default: false }, write: { type: 'boolean', default: false },
  } });
  const named = (wanted, known, what) => {
    for (const name of wanted ?? []) if (!known.includes(name)) throw new Error(`Unknown ${what} ${name}. Known: ${known.join(', ')}`);
    return known.filter(name => !wanted || wanted.includes(name));
  };
  const all = read('tasks.json');
  const ids = named(values.task, all.map(task => task.id), 'task');
  const tasks = all.filter(task => ids.includes(task.id));
  const chosen = named(values.mode, Object.keys(modes), 'mode');
  const maxTokens = Number(values['max-tokens']);
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) throw new Error('--max-tokens must be a positive whole number.');
  const takesFolder = ['replay', 'report'].includes(command);
  if (rest.length || Boolean(folder) !== takesFolder || (values.live && command !== 'run')) throw new Error(usage);
  const load = () => new Map(tasks.map(task => [task.id, loadSource(task, values.cache)]));

  if (command === 'report') return log(report(readLines(join(folder, 'trials.jsonl'))));

  if (command === 'prepare') {
    const engine = await findEngine();
    for (const language of new Set(tasks.map(task => task.language))) log(await buildImage(engine, language));
    for (const task of tasks) {
      fetchSource(task, values.cache);
      log(`${task.id} ${task.repository} ${task.reference.slice(0, 10)}`);
    }
    return;
  }

  if (command === 'validate') {
    const test = await sandbox(tasks);
    const proofs = read('proof.json');
    let failures = 0;
    for (const task of tasks) {
      const { problems, proof } = await prove(task, loadSource(task, values.cache), test);
      const { seconds, ...facts } = proof;
      if (!values.write && !isDeepStrictEqual(facts, (({ seconds: _, ...saved }) => saved)(proofs[task.id] ?? {}))) problems.push('differs from proof.json');
      failures += problems.length;
      log(`${task.id}: ${proof.failedBefore} failed before, ${proof.passed} passed after, ${seconds} s${Object.entries(proof.refusesReference).map(([mode, code]) => `, ${mode} refuses the reference diff (${code})`).join('')}${problems.length ? '. PROBLEM: ' + problems.join('; ') : ''}`);
      if (values.write && !problems.length) {
        proofs[task.id] = proof;
        const ordered = Object.fromEntries(all.filter(({ id }) => proofs[id]).map(({ id }) => [id, proofs[id]]));
        writeFileSync(new URL('proof.json', import.meta.url), JSON.stringify(ordered, null, 2) + '\n');
      }
    }
    if (failures) throw new Error(`${failures} problems.`);
    return;
  }

  const proofs = read('proof.json');
  const unproven = tasks.filter(task => !proofs[task.id]);
  if (unproven.length) throw new Error(`Validate first: ${unproven.map(task => task.id).join(', ')}`);

  if (command === 'check') {
    const [sources, test] = [load(), await sandbox(tasks)];
    let wrong = 0;
    for (const [name, { expected }] of Object.entries(scripts)) {
      const journal = values.out ? openJournal(join(values.out, name)) : { trials() {}, replies() {} };
      const replies = [];
      const settings = { tasks, sources, proofs, models: ['scripted/' + name], chosen, maxTokens, test };
      const request = createClient({
        prices: { ['scripted/' + name]: { input: 1, output: 1 } }, budget: createBudget(100), apiKey: 'no-key-for-scripted-replies',
        record: reply => { replies.push(reply); journal.replies(reply); }, send: fakeSend(name, sources),
      });
      const rows = await runSuite({ kind: 'scripted', ...settings, request, write: journal.trials });
      const again = await runSuite({ kind: 'replay', ...settings, request: createReplay(replies) });
      const summary = list => list.filter(row => row.type === 'trial').map(({ ms: _, tests, ...row }) => ({ ...row, failed: tests?.failed }));
      const same = isDeepStrictEqual(summary(rows), summary(again));
      const surprises = rows.filter(row => row.type === 'trial' && !expected.includes(row.outcome)
        && !(name === 'reference' && row.outcome === 'refused' && proofs[row.task].refusesReference[row.mode] === row.reason));
      wrong += surprises.length + !same + !rows.at(-1).complete;
      log(report(rows) + `\n\nExpected ${expected.join(' or ')}. ${surprises.length} surprises. The replay ${same ? 'matches' : 'DIFFERS'}.`);
      for (const row of surprises) log(`  ${row.task} ${row.mode}: ${row.outcome} ${row.reason}`);
      log('');
    }
    if (wrong) throw new Error(`The check found ${wrong} problems.`);
    return;
  }

  if (command === 'replay') {
    if (!values.out) throw new Error('replay needs --out with a new folder.');
    const [header] = readLines(join(folder, 'trials.jsonl'));
    if (header.suiteSha256 !== suiteSha256) throw new Error('The recorded run used another task file.');
    const replies = readLines(join(folder, 'replies.jsonl'));
    const planned = tasks.filter(task => header.tasks.includes(task.id));
    const [sources, test, journal] = [load(), await sandbox(planned), openJournal(values.out)];
    for (const reply of replies) journal.replies(reply);
    const rows = await runSuite({ kind: 'replay', tasks: planned, sources, proofs, models: header.models, chosen,
      maxTokens: header.maxTokens, request: createReplay(replies), test, write: journal.trials, details: { from: resolve(folder).split('/').at(-1), recordedAt: header.startedAt } });
    return log(report(rows));
  }

  if (command !== 'run') throw new Error(usage);
  const catalog = read('prices.json');
  const models = named(values.model, Object.keys(catalog.models), 'model');
  if (!values.model) throw new Error(`Choose a --model: ${models.join(', ')}`);
  const live = values.live ? liveOptions(values) : null;
  const prices = live ? await currentPrices(catalog.models, models, send) : catalog.models;
  log(`${tasks.length} tasks, output limit ${maxTokens} tokens, prices ${live ? 'from the catalog now' : `of ${catalog.checked}`} (${catalog.source})`);
  let worst = 0;
  for (const model of models) {
    const costs = estimate(prices[model], tasks.map(task => proofs[task.id]), maxTokens);
    worst += costs.worstUsd;
    log(`${model}: likely $${costs.likelyUsd.toFixed(4)} (${costs.input} tokens in, ${costs.output} out), $${costs.worstUsd.toFixed(4)} if every hunk needs a repair at the output limit`);
  }
  if (!live) return log('Dry run. Nothing was sent. Add --live --max-usd N --out DIR to pay for a run.');
  if (worst > live.maxUsd) log(`The cap of $${live.maxUsd} is below the worst case. The run stops before any request that could pass the cap.`);
  const [sources, test, journal] = [load(), await sandbox(tasks), openJournal(values.out)];
  const budget = createBudget(live.maxUsd);
  const request = createClient({ prices, budget, apiKey: live.apiKey, record: journal.replies, send });
  const rows = await runSuite({ kind: 'live', tasks, sources, proofs, models, chosen, maxTokens, request, test, write: journal.trials,
    details: { maxUsd: live.maxUsd, prices, pricesFrom: catalog.source } });
  log(report(rows));
  log(`\nCounted against the cap: $${budget.committedUsd.toFixed(4)} of $${live.maxUsd}.`);
  if (!rows.at(-1).complete) throw new Error('The run stopped early. Its journal is kept.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof BudgetError || error instanceof SandboxError ? `Refused: ${error.message}` : error.message);
    process.exitCode = 1;
  });
}
