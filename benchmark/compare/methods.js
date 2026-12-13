import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_MODEL } from '../../src/env.js';
import { parseDiffPerFile } from '../../src/applydiff.js';
import { callLlmForApply, smartapply, SmartApplyError } from '../../src/gptdiff.js';

export const models = {
  smartapply: DEFAULT_MODEL,
  morph: 'morph/morph-v3-fast',
  frontier: 'openai/gpt-6.3-astra',
  glm: 'z-ai/glm-5.4',
};

class NeedsFallback extends Error {}
export class Refusal extends Error {}

export function readCases(document) {
  const cases = Array.isArray(document) ? document : document.examples;
  if (!Array.isArray(cases) || !cases.length) throw new Error('Expected a nonempty array of cases');
  const ids = new Set();
  const fileMap = (value) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((content) => typeof content === 'string');
  return cases.map((item) => {
    const id = item.id ?? item.name;
    const patch = item.patch ?? item.diff;
    if (typeof id !== 'string' || !id || ids.has(id) || typeof patch !== 'string' ||
        !fileMap(item.original) || !fileMap(item.expected)) {
      throw new Error(`Invalid or duplicate case: ${id}`);
    }
    ids.add(id);
    return { id, original: item.original, patch, expected: item.expected };
  });
}

async function rewriteFiles(method, original, patch, complete) {
  const parsed = parseDiffPerFile(patch);
  // A file-level rewrite can still try an edit in a format the diff parser missed.
  // Only original paths and edit text are available to the model.
  const paths = Object.keys(original);
  const targets = parsed.length ? parsed : paths.map((path) => [path, patch]);
  if (!targets.length) throw new Refusal('No target file');
  const files = { ...original };
  await Promise.all(targets.map(async ([destination, filePatch]) => {
    // A unified diff can label its second file after.c or include a timestamp.
    // In an existing-file edit, prefer an existing destination, then the source
    // path in the --- header, then the sole supplied input. Keep creations and
    // explicit git renames distinct.
    const oldPath = /^--- ([^\t\n]+)/m.exec(filePatch)?.[1]?.replace(/^a\//, '');
    const modifies = oldPath && oldPath !== '/dev/null' && !/^rename (from|to) /m.test(filePatch);
    let path = destination;
    if (modifies && !Object.hasOwn(original, destination)) {
      if (Object.hasOwn(original, oldPath)) path = oldPath;
      else if (paths.length === 1 && targets.length === 1) path = paths[0];
    }
    if (parsed.length && filePatch.split('\n').includes('+++ /dev/null')) {
      delete files[path];
      return;
    }
    const instruction = `Apply the supplied edit to ${path}. Preserve all unrelated content and whitespace. Return the entire updated file with no commentary or code fence.`;
    const source = Object.hasOwn(original, path) ? original[path] : '';
    const update = targets.length === 1 ? patch : filePatch;
    const messages = method === 'morph'
      ? [{ role: 'user', content: `<instruction>${instruction}</instruction>\n<code>${source}</code>\n<update>${update}</update>` }]
      : [{ role: 'system', content: instruction }, { role: 'user', content: JSON.stringify({ source, edit: update }) }];
    const response = await complete({ model: models[method], messages });
    Object.defineProperty(files, path, {
      value: response.choices[0].message.content, enumerable: true, configurable: true, writable: true,
    });
  }));
  return files;
}

// Each row is one whole corpus case, including every file in a multi-file edit.
export async function measure(method, item, request) {
  const calls = [];
  const inFlight = [];
  const fallbackPaths = new Set();
  function complete(input) {
    const call = { model: input.model, usd: null };
    calls.push(call);
    const work = (async () => {
      const response = await request(input);
      const usage = response.usage;
      if (!Number.isFinite(usage?.cost) || usage.cost < 0) throw new Error('Missing usage.cost');
      Object.assign(call, { usd: usage.cost, inputTokens: usage.prompt_tokens,
        outputTokens: usage.completion_tokens, servedModel: response.model, provider: response.provider });
      const choice = response.choices?.[0];
      if (['content_filter', 'length'].includes(choice?.finish_reason) || choice?.message?.refusal) {
        throw new Refusal('Refused or incomplete rewrite');
      }
      if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') {
        throw new Error('Invalid completion');
      }
      return response;
    })();
    inFlight.push(work);
    return work;
  }

  const start = performance.now();
  let output;
  let failure;
  try {
    if (method === 'smartapply' || method === 'offline') {
      output = await smartapply(item.patch, item.original, {
        model: models.smartapply,
        callLlmForApply: (path, content, diff, model, options) => {
          fallbackPaths.add(path);
          if (method === 'offline') throw new NeedsFallback();
          return callLlmForApply(path, content, diff, model, { ...options, callLlm: complete });
        },
      });
    } else {
      output = await rewriteFiles(method, item.original, item.patch, complete);
    }
  } catch (error) {
    failure = error;
  }
  // smartapply can reject while sibling file requests are still being billed.
  const settled = await Promise.allSettled(inFlight);
  const ms = performance.now() - start;
  for (const result of settled) {
    if (result.status === 'rejected' && !(result.reason instanceof Refusal)) failure = result.reason;
  }
  let outcome;
  if (failure instanceof NeedsFallback) outcome = 'deferred';
  else if (failure instanceof SmartApplyError || failure instanceof Refusal) outcome = 'refused';
  else if (failure) outcome = 'error';
  else if (isDeepStrictEqual(output, item.expected)) outcome = 'correct';
  else outcome = 'wrong';
  return { id: item.id, method, outcome, fallbackFiles: fallbackPaths.size, ms, calls,
    ...(outcome === 'error' && { error: failure.message, httpStatus: failure.httpStatus }) };
}

export function table(rows) {
  const lines = [
    '| Method | Exact / applies | Accuracy | Wrong | Refused | Deferred | Errors | API calls | p50 ms | p95 ms | USD / 1k applies |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const method of new Set(rows.map((row) => row.method))) {
    const group = rows.filter((row) => row.method === method);
    const count = (outcome) => group.filter((row) => row.outcome === outcome).length;
    const times = group.map((row) => row.ms).sort((a, b) => a - b);
    const percentile = (p) => times[Math.ceil(p * times.length) - 1].toFixed(3);
    const calls = group.flatMap((row) => row.calls);
    const usd = calls.reduce((sum, call) => sum + call.usd, 0);
    const cost = calls.every((call) => Number.isFinite(call.usd)) ? (1000 * usd / group.length).toFixed(4) : 'unknown';
    lines.push(`| ${method} | ${count('correct')} / ${group.length} | ${(100 * count('correct') / group.length).toFixed(1)}% | ${count('wrong')} | ${count('refused')} | ${count('deferred')} | ${count('error')} | ${calls.length} | ${percentile(0.5)} | ${percentile(0.95)} | ${cost} |`);
  }
  return lines.join('\n');
}
