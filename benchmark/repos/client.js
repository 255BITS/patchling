import { createHash } from 'node:crypto';
import { callLlm } from '../../src/index.js';

export const baseUrl = 'https://nano-gpt.com/api/v1';
export const catalogUrl = baseUrl + '/models?detailed=true';

/** Raised before a request is sent. Nothing was paid for it. */
export class BudgetError extends Error {}
/** A replay met a request that the recorded run never made. */
export class MissingReplyError extends Error {}

const amount = value => (Number.isFinite(value) && value >= 0 ? value : null);
const listPrice = (price, input, output) => (input * price.input + output * price.output) / 1e6;

/** The most these tokens can cost: input at the cache-write rate if that is higher, and 20% for routing surcharges. */
const highestPrice = (price, input, output) =>
  1.2 * listPrice({ input: Math.max(price.input, price.cacheWrite ?? 0), output: price.output }, input, output);

/** The most one request can cost. A token is at least one byte, so the byte count bounds the input. */
export const ceilingUsd = (price, messages, maxTokens) =>
  highestPrice(price, Buffer.byteLength(JSON.stringify(messages)) + 1024, maxTokens);

/** Money is reserved before a request and replaced by its cost after it. Without a reply it stays reserved. */
export function createBudget(maxUsd) {
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new BudgetError('Set a positive --max-usd.');
  let committed = 0;
  return {
    get committedUsd() { return committed; },
    reserve(usd) {
      if (!Number.isFinite(usd) || usd < 0) throw new BudgetError('Unknown request cost.');
      if (committed + usd > maxUsd) {
        throw new BudgetError(`The next request could cost $${usd.toFixed(4)}. $${committed.toFixed(4)} of $${maxUsd} is used.`);
      }
      committed += usd;
      return actual => {
        committed += actual - usd;
        if (actual > usd) throw new BudgetError(`A request cost up to $${actual.toFixed(4)}, more than its limit of $${usd.toFixed(4)}.`);
      };
    },
  };
}

/** Identifies a request by everything that shapes the reply. */
export const requestKey = ({ model, messages, maxTokens, temperature, reasoningEffort }) => createHash('sha256')
  .update(JSON.stringify([model, messages, maxTokens, temperature ?? null, reasoningEffort ?? null])).digest('hex');

/**
 * Read the list price (`usd`), the charge (`billedUsd`) and the amount that counts against the cap (`countedUsd`).
 * NanoGPT returns the charge in `usage.cost`, but not always. `x_nanogpt_pricing` can be a mere estimate.
 */
function readUsage(price, reservedUsd, body) {
  let data = null;
  try { data = JSON.parse(body); } catch { /* An error page has no usage. */ }
  const usage = data?.usage, pricing = data?.x_nanogpt_pricing;
  const input = amount(usage?.prompt_tokens), output = amount(usage?.completion_tokens);
  const usd = input === null || output === null ? null : listPrice(price, input, output) || null;
  const billedUsd = (usage?.currency ?? 'USD') === 'USD' ? amount(usage?.cost) : null;
  const estimate = pricing?.currency === 'USD' ? amount(pricing.amount) : pricing?.paymentSource === 'USD' ? amount(pricing.cost) : null;
  // Without a charge the margin stays. Without token counts too, the whole reservation stays. Zero is not a count.
  const least = billedUsd || (input > 0 && output > 0 ? highestPrice(price, input, output) : reservedUsd);
  return { input, output, usd, billedUsd, countedUsd: Math.max(least, usd ?? 0, estimate ?? 0) };
}

/**
 * Make the client that generation and repair share. Every request passes the budget first,
 * and every reply is recorded before Patchling reads it.
 * @param {{ prices: Record<string, any>, budget: ReturnType<typeof createBudget>, apiKey: string,
 *   record: (reply: object) => void, send?: Function }} options
 */
export function createClient({ prices, budget, apiKey, record, send = fetch }) {
  return async function request(options, { task, stage, calls }) {
    const price = Object.hasOwn(prices, options.model) ? prices[options.model] : null;
    if (!price) throw new BudgetError(`No published price for ${options.model}.`);
    if (!Number.isSafeInteger(options.maxTokens) || options.maxTokens < 1) throw new BudgetError('A request needs an output limit.');
    const reservedUsd = ceilingUsd(price, options.messages, options.maxTokens);
    const settle = budget.reserve(reservedUsd);
    const call = { stage, status: null, input: null, output: null, usd: null, billedUsd: null, ms: null };
    calls.push(call);
    const started = performance.now();
    return callLlm({
      ...options, apiKey, baseUrl,
      maxRetries: 0, // A retry would be a second paid request.
      fetchImpl: async (url, init) => {
        const signal = AbortSignal.any([init.signal, AbortSignal.timeout(600_000)].filter(Boolean));
        // Ask for the charge, token counts and standard routing. Other routing settings of the account change the price.
        const sent = JSON.stringify({ ...JSON.parse(init.body), include_usage: true, provider: { sort: 'none' } });
        const response = await send(url, { ...init, body: sent, redirect: 'error', signal }, { task, stage });
        const body = (await response.text()).replaceAll(apiKey, '[key]');
        const { countedUsd, ...usage } = readUsage(price, reservedUsd, body);
        Object.assign(call, usage, { status: response.status, ms: Math.round(performance.now() - started) });
        record({ key: requestKey(options), task: task.id, model: options.model, ...call, countedUsd, body });
        settle(countedUsd);
        return new Response(body, { status: response.status });
      },
    });
  };
}

/** Answer from recorded replies. This client cannot reach the network. */
export function createReplay(replies) {
  const recorded = new Map(replies.map(reply => [reply.key, reply]));
  return async function request(options, { stage, calls }) {
    const reply = recorded.get(requestKey(options));
    if (!reply) throw new MissingReplyError('No recorded reply for this request.');
    const { status, input, output, usd, billedUsd, ms, body } = reply;
    calls.push({ stage, status, input, output, usd, billedUsd, ms });
    return callLlm({ ...options, apiKey: 'replay', baseUrl, maxRetries: 0, fetchImpl: async () => new Response(body, { status }) });
  };
}

/** Compare the recorded prices with the public catalog and keep the higher of each. */
export async function currentPrices(recorded, models, send = fetch) {
  const response = await send(catalogUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new BudgetError(`The price catalog returned HTTP ${response.status}.`);
  const { data } = await response.json();
  return Object.fromEntries(models.map(model => {
    const pricing = data.find(entry => entry.id === model && entry.available !== false)?.pricing;
    if (pricing?.currency !== 'USD' || pricing.unit !== 'per_million_tokens' || [pricing.prompt, pricing.completion].some(rate => amount(rate) === null)) {
      throw new BudgetError(`The catalog has no usable price for ${model}.`);
    }
    const known = recorded[model];
    return [model, {
      input: Math.max(known.input, pricing.prompt),
      output: Math.max(known.output, pricing.completion),
      cacheWrite: Math.max(known.cacheWrite ?? 0, 1000 * (pricing.cacheWriteInputPer1kTokens ?? 0)),
    }];
  }));
}

/**
 * Estimate one run of some tasks. The likely figure assumes 3 bytes per token, 3,000 reasoning tokens per request,
 * a diff as long as the reference, and one repair of the largest file in a quarter of the tasks.
 * The worst case repairs every hunk of the reference with the whole file and the full output limit.
 * smartapply sends one request per failed hunk, so a diff with more hunks can cost more. Only the budget is a bound.
 */
export function estimate(price, proofs, maxTokens) {
  const tokens = bytes => bytes / 3;
  let input = 0, output = 0, worst = 0;
  for (const { promptBytes, patchBytes, visibleBytes, hunks } of proofs) {
    const sizes = Object.values(visibleBytes);
    const largest = tokens(Math.max(...sizes));
    input += tokens(promptBytes) + (largest + tokens(patchBytes)) / 4;
    output += 3000 + tokens(patchBytes) + (3000 + largest) / 4;
    const repairs = Object.entries(visibleBytes).flatMap(([path, size]) => Array(hunks[path]).fill(size + maxTokens + 2048));
    for (const bytes of [promptBytes, ...repairs]) {
      worst += highestPrice(price, bytes + 1024, maxTokens);
    }
  }
  return { input: Math.round(input), output: Math.round(output), likelyUsd: listPrice(price, input, output), worstUsd: worst };
}
