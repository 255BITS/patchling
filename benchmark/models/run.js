import { execFileSync } from 'node:child_process';
import { open, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callLlm } from '../../src/index.js';
import { inputTokenAllowance, maxOutputTokens, plan, suiteSha256, tasks, trial } from './suite.js';
import { renderReport } from './report.js';

const baseUrl = 'https://nano-gpt.com/api/v1';
const catalogUrl = baseUrl + '/models?detailed=true';
const concurrency = 4;

function nonnegative(n) {
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function measuredClient(roster, budgetUsd, apiKey, fetchImpl = fetch) {
  const counts = new Map();
  let reservedUsd = 0;
  let stopped = false;
  async function complete(options, metric) {
    const model = roster.find(m => m.id === options.model);
    const inputBytes = Buffer.byteLength(JSON.stringify(options.messages));
    const count = counts.get(model?.id) ?? 0;
    // One byte per input token plus room for hidden chat framing. Refuse
    // oversize messages before transport, including model-generated repairs.
    if (!model || inputBytes + 512 > inputTokenAllowance || options.maxTokens !== maxOutputTokens) {
      stopped = true;
      throw new Error('Request outside benchmark limits');
    }
    if (stopped || count >= model.maxCalls || reservedUsd + model.perCallUsd > budgetUsd) {
      stopped = true;
      throw new Error('Run stopped before transport');
    }
    // Reserve synchronously and retain reservations even after network errors.
    reservedUsd += model.perCallUsd;
    counts.set(model.id, count + 1);
    return callLlm({
      ...options, apiKey, baseUrl, maxRetries: 0,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        body.include_usage = true;
        // Use NanoGPT's standard model price. Explicit price sorting or
        // a provider pin changes routing, billing and model availability.
        body.provider = { sort: 'none' };
        const response = await fetchImpl(url, {
          ...init, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(120_000),
        });
        metric.status = response.status;
        if ([401, 402, 403, 429].includes(response.status)) stopped = true;
        // Read the raw response even when the library rejects a truncated
        // completion. Persist only numeric counters and HTTP status.
        const data = await response.clone().json().catch(() => null);
        metric.input = nonnegative(data?.usage?.prompt_tokens);
        metric.output = nonnegative(data?.usage?.completion_tokens);
        const price = data?.x_nanogpt_pricing;
        if (price?.currency === 'USD') metric.billedUsd = nonnegative(price.amount);
        if (metric.billedUsd === null && price?.paymentSource === 'USD') metric.billedUsd = nonnegative(price.cost);
        if (metric.billedUsd !== null && metric.billedUsd > model.perCallUsd) stopped = true;
        return response;
      },
    });
  }
  return { complete, isStopped: () => stopped };
}

async function main([mode, file, arg, ...rest]) {
  if (mode === 'report' && file && !rest.length) {
    const [header, ...rows] = (await readFile(file, 'utf8')).trimEnd().split('\n').map(s => JSON.parse(s));
    console.log(renderReport(header, rows, arg));
    return;
  }
  const live = mode === 'run';
  if (rest.length || (live ? !file || !(Number(arg) > 0 && Number.isFinite(Number(arg))) : mode !== 'plan' || file)) {
    throw new Error('Usage: node benchmark/models/run.js plan | run NEW.jsonl MAX_USD | report RUN.jsonl [markdown|html]');
  }
  const resp = await fetch(catalogUrl, { signal: AbortSignal.timeout(30_000) });
  if (!resp.ok) throw new Error('Catalog returned HTTP ' + resp.status);
  const roster = plan((await resp.json()).data);
  const ceiling = roster.reduce((sum, m) => sum + m.ceilingUsd, 0);
  console.error('Catalog checked. ' + tasks.length * roster.length + ' trials, reserved ceiling $' + ceiling.toFixed(6));
  if (!live) {
    console.table(roster.map(({ id, prompt, completion, maxCalls, ceilingUsd }) => ({ id, prompt, completion, maxCalls, ceilingUsd })));
    return;
  }
  const budgetUsd = Number(arg);
  if (ceiling > budgetUsd) throw new Error('Planned ceiling exceeds approved USD budget.');
  if (!process.env.NANOGPT_API_KEY) throw new Error('Set NANOGPT_API_KEY for the approved live run.');
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8' }).trim();
  const manifest = { schema: 1, startedAt: new Date().toISOString(), revision, suiteSha256, catalogUrl, roster,
    maxOutputTokens, inputTokenAllowance, concurrency, budgetUsd, maxRetries: 0, routing: 'default (sort none)' };
  const client = measuredClient(roster, budgetUsd, process.env.NANOGPT_API_KEY);
  const journal = await open(file, 'wx');
  try {
    await journal.writeFile(JSON.stringify(manifest) + '\n');
    for (const [i, task] of tasks.entries()) {
      // Rotate model order to distribute request timing across the roster.
      const ordered = roster.slice(i % roster.length).concat(roster.slice(0, i % roster.length));
      for (let j = 0; j < ordered.length; j += concurrency) {
        const batch = await Promise.all(ordered.slice(j, j + concurrency).map(m => trial(task, m.id, client.complete)));
        await journal.writeFile(batch.map(row => JSON.stringify(row) + '\n').join(''));
        if (client.isStopped()) throw new Error('Stopped at a request limit, budget, credential, balance or rate-limit signal. Partial trials retained.');
      }
      console.error((i + 1) + '/' + tasks.length + ' ' + task.id);
    }
  } finally {
    await journal.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
