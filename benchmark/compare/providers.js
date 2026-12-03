import { models } from './methods.js';

const nano = 'https://nano-gpt.com/api/v1';
const openrouter = 'https://openrouter.ai/api/v1';

// Both API catalogs are public. Keep each credential scoped to its issuer.
export async function discover(methods, fetchImpl = fetch) {
  const routes = {};
  const catalogs = new Map();
  for (const method of methods) {
    const morph = method === 'morph';
    const base = morph ? openrouter : nano;
    const catalogUrl = base + (morph ? '/models' : '/models?detailed=true');
    if (!catalogs.has(base)) {
      const response = await fetchImpl(catalogUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`Catalog HTTP ${response.status} (${base})`);
      catalogs.set(base, (await response.json()).data);
    }
    const model = models[method];
    const entry = catalogs.get(base).find((candidate) => candidate.id === model && candidate.available !== false);
    if (!entry) throw new Error(`Unavailable model: ${model}`);
    const price = entry.pricing;
    if (!price) throw new Error(`Missing pricing for ${model}`);
    if (!morph && (price?.currency !== 'USD' || price.unit !== 'per_million_tokens')) {
      throw new Error(`Unknown pricing unit for ${model}`);
    }
    const perMillion = morph ? 1_000_000 : 1;
    // Reserve the highest published cache-write or long-context tier as well.
    const input = Math.max(Number(price.prompt) * perMillion, 1000 * (price.cacheReadInputPer1kTokens ?? 0),
      1000 * (price.cacheWriteInputPer1kTokens ?? 0), 1000 * (price.inputPer1kTokensAbove200k ?? 0),
      1000 * (price.cacheWriteInputPer1kTokensAbove200k ?? 0));
    const output = Math.max(Number(price.completion) * perMillion, 1000 * (price.outputPer1kTokensAbove200k ?? 0));
    if (![input, output].every((rate) => Number.isFinite(rate) && rate > 0)) throw new Error('Missing token rates');
    routes[model] = { base, input, output, price };
  }
  return routes;
}

export function meteredClient(routes, { budget, maxTokens, record, fetchImpl = fetch }) {
  let committed = 0;
  let sequence = 0;
  return async function request({ model, messages, temperature }) {
    const route = routes[model];
    const morph = route.base === openrouter;
    const key = morph ? process.env.OPENROUTER_API_KEY : process.env.NANOGPT_API_KEY;
    if (!key) throw new Error(`Missing ${morph ? 'OPENROUTER_API_KEY' : 'NANOGPT_API_KEY'}`);
    const body = { model, messages, temperature, max_tokens: maxTokens, usage: { include: true },
      provider: { allow_fallbacks: false },
    };
    // Text-only byte-level tokenizers: even one token per UTF-8 byte is covered.
    // Include generous framing headroom; no tools, media or web-search suffixes.
    const inputBound = Buffer.byteLength(JSON.stringify(messages)) + 4096;
    if (morph || model === models.smartapply) {
      body.provider.max_price = { prompt: route.input, completion: route.output };
    }
    if (!morph) body.tool_choice = 'none';
    if (model === models.frontier) body.reasoning_effort = 'low';
    const reserved = Math.ceil(inputBound * route.input + maxTokens * route.output) / 1_000_000;
    if (committed + reserved > budget) throw new Error('Remaining budget is below the maximum cost of the next call');
    const seq = ++sequence;
    committed += reserved;
    record({ event: 'reserve', seq, model, inputBound, maxTokens, reserved });
    // Keep the reservation on any unknown charge (timeout, missing billing, etc).
    // No client retries, HTTP redirects, model lists, or automatic top-ups.
    const response = await fetchImpl(route.base + '/chat/completions', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(180_000),
    });
    record({ event: 'http', seq, status: response.status, requestId: response.headers.get('x-request-id') });
    if (!response.ok) throw new Error(`Inference HTTP ${response.status} (${model})`);
    const data = await response.json();
    const billing = data.x_nanogpt_pricing;
    const usd = !morph && billing?.currency === 'USD' && Number.isFinite(billing.amount)
      ? billing.amount : data.usage?.cost;
    if (!Number.isFinite(usd) || usd < 0 || (!morph && billing?.currency && billing.currency !== 'USD')) {
      throw new Error('Missing settled USD charge');
    }
    record({ event: 'settle', seq, usd });
    committed += usd - reserved;
    if (usd > reserved || data.usage?.prompt_tokens > inputBound || data.usage?.completion_tokens > maxTokens) {
      throw new Error('Provider exceeded the reserved request bound');
    }
    return { ...data, usage: { ...data.usage, cost: usd } };
  };
}
