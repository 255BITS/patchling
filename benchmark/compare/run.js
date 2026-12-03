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
    jobs: { type: 'string', default: '1' },
    'budget-usd': { type: 'string' }, 'max-tokens': { type: 'string', default: '2048' },
  }, allowPositionals: true,
});
if (positionals.length !== 1) throw new Error('Supply one corpus JSON file. See docs/fast-apply-comparison.md');
const methods = values.methods.split(',');
const live = methods.some((method) => method !== 'offline');
if (new Set(methods).size !== methods.length || methods.some((method) => method !== 'offline' && !Object.hasOwn(models, method))) {
  throw new Error('Choose among offline, smartapply, morph, frontier and glm');
}
const budget = Number(values['budget-usd']);
const maxTokens = Number(values['max-tokens']);
if (live && (!values.out || !Number.isFinite(budget) || budget <= 0 || !Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
  throw new Error('Live methods require --out NEW.jsonl, a positive --budget-usd and a positive --max-tokens');
}
const jobs = Number(values.jobs);
if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('--jobs must be a positive integer');
const bytes = readFileSync(positionals[0]);
const cases = readCases(JSON.parse(bytes));
const manifest = {
  event: 'start', mode: live ? 'live' : 'offline', started: new Date().toISOString(),
  corpusSha256: createHash('sha256').update(bytes).digest('hex'), cases: cases.length, methods, jobs,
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
for (let start = 0; start < cases.length; start += jobs) {
  const batch = cases.slice(start, start + jobs);
  const settled = await Promise.allSettled(batch.map(async (item, position) => {
    for (let offset = 0; offset < methods.length; offset++) {
      const method = methods[(start + position + offset) % methods.length];
      const row = await measure(method, item, request);
      record({ event: 'case', ...row });
      rows.push(row);
      if (row.outcome === 'error' && !(row.httpStatus >= 500 || row.httpStatus === 429)) {
        throw new Error(`Stopped at ${item.id} (${method}): ${row.error}`);
      }
    }
  }));
  const failed = settled.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  // Preserve individual provider outages in the denominator. Stop when a
  // whole batch for a method failed, instead of spending down a broken route.
  const ids = new Set(batch.map((item) => item.id));
  for (const method of methods) {
    const current = rows.filter((row) => ids.has(row.id) && row.method === method);
    if (current.every((row) => row.outcome === 'error')) throw new Error(`Provider failure across batch: ${method}`);
  }
}
console.log(table(rows));
record({ event: 'complete', rows: rows.length });
