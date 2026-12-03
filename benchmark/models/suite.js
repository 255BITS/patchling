import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { buildEnvironment, callLlmForApply, generateDiff, parseDiffPerFile, smartapply } from '../../src/index.js';

const fixtureBytes = readFileSync(new URL('./tasks.json', import.meta.url));
export const tasks = JSON.parse(fixtureBytes);
export const suiteSha256 = createHash('sha256').update(fixtureBytes).digest('hex');
export const models = [
  'deepseek/deepseek-v4.1-flash-1017',
  'xiaomi/mimo-v2.6-flash',
  'z-ai/glm-5.3-flash',
  'qwen/qwen3-coder-next',
  'openai/gpt-5.4-nano',
  'google/gemini-3.1-flash-lite',
  'minimax/minimax-m3.1-flash',
  'meta-llama/llama-3.3-70b-instruct',
];
export const maxOutputTokens = 1024;
export const inputTokenAllowance = 6144;

function allowedPaths(task) {
  return new Set([...Object.keys(task.before), ...Object.keys(task.after)]);
}

export function plan(catalog) {
  const maxCalls = tasks.reduce((sum, task) => sum + 1 + allowedPaths(task).size, 0);
  return models.map(id => {
    const entry = catalog.find(m => m.id === id);
    const pricing = entry?.pricing;
    if (!entry || entry.available === false || !entry.architecture?.output_modalities?.includes('text')) {
      throw new Error('Missing, paused or non-text NanoGPT model: ' + id);
    }
    if (pricing?.unit !== 'per_million_tokens' || pricing.currency !== 'USD' ||
        ![pricing.prompt, pricing.completion].every(n => Number.isFinite(n) && n >= 0)) {
      throw new Error('Missing USD per-million token rates for ' + id);
    }
    const { prompt, completion } = pricing;
    // The public catalog quotes base USD/M. Allow routing markup and reserve
    // advertised cache charges in addition to base input charges.
    const maxPrice = { prompt: prompt * 1.2, completion: completion * 1.2 };
    const cachePerMillion = 1000 * Math.max(0, pricing.cacheReadInputPer1kTokens ?? 0, pricing.cacheWriteInputPer1kTokens ?? 0);
    const perCallUsd = (inputTokenAllowance * (maxPrice.prompt + cachePerMillion) + maxOutputTokens * maxPrice.completion) / 1e6;
    if (!Number.isFinite(perCallUsd)) throw new Error('Invalid cache rates for ' + id);
    return { id, prompt, completion, maxPrice, maxCalls, perCallUsd, ceilingUsd: maxCalls * perCallUsd };
  });
}

function matches(task, actual) {
  if (!isDeepStrictEqual(Object.keys(actual).sort(), Object.keys(task.after).sort())) return false;
  return Object.entries(task.after).every(([path, expected]) => {
    if (task.category !== 'json' || expected === task.before[path]) return actual[path] === expected;
    try {
      return isDeepStrictEqual(JSON.parse(actual[path]), JSON.parse(expected));
    } catch {
      return false;
    }
  });
}

// complete receives the real Patchling messages for both stages. Only the
// before-map and the goal are exposed to the generator.
export async function trial(task, model, complete) {
  const started = performance.now();
  const calls = [];
  const repairs = [];
  async function invoke(stage, options) {
    const metric = { stage, status: null, input: null, output: null, billedUsd: null };
    calls.push(metric);
    return complete(options, metric);
  }
  const opts = { model, maxTokens: maxOutputTokens, temperature: 0 };
  const instructions = task.goal + '\nPreserve all other file contents, formatting and final newlines.';
  let outcome;
  let phase = 'generation';
  try {
    const diff = await generateDiff(buildEnvironment(task.before), instructions, {
      ...opts, callLlm: options => invoke('generate', options),
    });
    const patches = parseDiffPerFile(diff);
    const allowed = allowedPaths(task);
    if (!patches.length) {
      outcome = 'no-patch';
    } else if (patches.some(([path]) => !allowed.has(path))) {
      outcome = 'unexpected-path';
    } else {
      phase = 'apply';
      const files = await smartapply(diff, task.before, {
        ...opts,
        callLlmForApply(path, original, patch, id, applyOptions) {
          const repair = callLlmForApply(path, original, patch, id, {
            ...applyOptions, callLlm: options => invoke('repair', options),
          });
          repairs.push(repair);
          return repair;
        },
      });
      outcome = matches(task, files) ? 'correct' : 'wrong-files';
    }
  } catch (error) {
    // Record a fixed label. Provider error bodies can contain private metadata.
    outcome = error.name === 'IncompleteCompletionError' ? 'incomplete-' + phase : phase + '-error';
  }
  // smartapply can reject while another file's repair is still being billed.
  await Promise.allSettled(repairs);
  return { model, task: task.id, outcome, latencyMs: Math.round(performance.now() - started), calls };
}
