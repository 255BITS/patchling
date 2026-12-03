import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { arch, cpus, platform } from 'node:os';
import { parseArgs } from 'node:util';
import { models, measure, readCases, table } from './methods.js';
import { discover, meteredClient } from './providers.js';

const { values, positionals } = parseArgs({
  options: {
    methods: { type: 'string', default: 'offline' }, out: { type: 'string' },
    'budget-usd': { type: 'string' }, 'max-tokens': { type: 'string', default: '2048' },
    limit: { type: 'string' },
  }, allowPositionals: true,
});
if (positionals.length !== 1) throw new Error('Supply one corpus JSON file. See docs/fast-apply-comparison.md');
const methods = values.methods.split(',');
const live = methods.some((method) => method !== 'offline');
if (new Set(methods).size !== methods.length || methods.some((method) => method !== 'offline' && !Object.hasOwn(models, method))) {
  throw new Error('Choose among offline, smartapply, morph and frontier');
}
const budget = Number(values['budget-usd']);
const maxTokens = Number(values['max-tokens']);
if (live && (!values.out || !Number.isFinite(budget) || budget <= 0 || !Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
  throw new Error('Live methods require --out NEW.jsonl, a positive --budget-usd and a positive --max-tokens');
}
const bytes = readFileSync(positionals[0]);
let cases = readCases(JSON.parse(bytes));
const population = cases.length;
if (values.limit !== undefined) {
  const limit = Number(values.limit);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('Expected a positive --limit');
  // Fix the sample before measuring, independently of source length and correctness.
  const rank = (id) => createHash('sha256').update(id).digest('hex');
  cases = cases.map((item) => ({ item, rank: rank(item.id) }))
    .sort((a, b) => a.rank.localeCompare(b.rank)).slice(0, limit).map(({ item }) => item);
}
const manifest = {
  event: 'start', mode: live ? 'live' : 'offline', started: new Date().toISOString(),
  corpusSha256: createHash('sha256').update(bytes).digest('hex'), population, cases: cases.length, methods,
  git: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: new URL('.', import.meta.url), encoding: 'utf8' }).trim(),
  node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
};
let request;
if (live) {
  const paid = methods.filter((method) => method !== 'offline');
  for (const method of paid) {
    const name = method === 'morph' ? 'OPENROUTER_API_KEY' : 'NANOGPT_API_KEY';
    if (!process.env[name]) throw new Error(`Set ${name} for ${method}`);
  }
  const routes = await discover(paid);
  Object.assign(manifest, { routes, budget, maxTokens });
  request = meteredClient(routes, { budget, maxTokens, record });
}
if (values.out) writeFileSync(values.out, JSON.stringify(manifest) + '\n', { flag: 'wx', mode: 0o600 });
function record(entry) {
  if (values.out) appendFileSync(values.out, JSON.stringify(entry) + '\n');
}

const rows = [];
for (const [index, item] of cases.entries()) {
  for (let offset = 0; offset < methods.length; offset++) {
    const method = methods[(index + offset) % methods.length];
    const row = await measure(method, item, request);
    record({ event: 'case', ...row });
    if (row.outcome === 'error') throw new Error(`Stopped at ${item.id} (${method}): ${row.error}`);
    rows.push(row);
  }
}
console.log(table(rows));
record({ event: 'complete', rows: rows.length });
