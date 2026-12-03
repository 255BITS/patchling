/**
 * gptdiff-js core: generateDiff + smartapply.
 *
 * A browser-first port of the gptdiff Python package, scoped to the two main
 * APIs. LLM access is injectable (`opts.callLlm` / `opts.callLlmForApply`) so
 * the logic is fully unit-testable without network access.
 */

import { mapLimit, throwIfAborted, withSignal } from './async.js';
import {
  parseDiffPerFile,
  applyPatchToFile,
  isDeletionPatch,
  applyAdaptedIdentifiers,
  applyIntentIgnoringBadContext,
  diffOutputViolatesIntent,
} from './applydiff.js';
import {
  swallowReasoning,
  stripBadOutput,
  stripThinkTags,
  extractDiffBlocks,
} from './text.js';
import {
  callLlm as defaultCallLlm,
  resolveApiKey,
  resolveBaseUrl,
} from './llm.js';
import { isParsedEditBlock, readEditBlocks } from './editblocks.js';
import { diffToolPrompt, applySystemPrompt, applyRegionPrompt, applyReminder, modelUserPrompt } from './prompts.js';
import { repairWithWindows } from './repair-window.js';
import { getEnv, DEFAULT_MODEL } from './env.js';
import { countTokens } from './filter.js';

/**
 * Thrown by {@link smartapply} when it refuses to write a file: the model's
 * rewrite changed lines the diff did not add or remove, and the edit could
 * not be replayed from the diff's `+`/`-` lines without guessing. Mirrors
 * `SmartApplyError` in the Python package. Provider and network failures are
 * not wrapped; they propagate as the original error.
 */
export class SmartApplyError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'SmartApplyError';
  }
}

/**
 * Rebuild the environment string from a `{ path: content }` map.
 *
 * Opt-in relevance filter: pass `{ decisions }` from `filterRelevant` and
 * only files whose decision is `"yes"` are included. An array of those
 * decisions is also accepted as the second argument. Omit it and every file
 * is included, in insertion order. Every other file stays out of the
 * string that `generateDiff` sees.
 *
 * `onTokenEstimate` receives the estimated tokens in the serialized string.
 * Above `tokenBudget` (default 128,000, null disables), the builder warns
 * or throws a RangeError when `onOverBudget` is "error".
 *
 * @param {Record<string, string>} filesDict
 * @param {{
 *   decisions?: Array<{ path?: string, decision?: string }>,
 *   tokenBudget?: number | null,
 *   onOverBudget?: 'warn' | 'error',
 *   onTokenEstimate?: (estimatedTokens: number) => void
 * } | Array<{ path?: string, decision?: string }>} [opts]
 * @returns {string}
 */
export function buildEnvironment(filesDict, opts) {
  const { decisions, tokenBudget = 128_000, onOverBudget = 'warn', onTokenEstimate } =
    Array.isArray(opts) ? { decisions: opts } : (opts || {});
  if (tokenBudget !== null && (!Number.isSafeInteger(tokenBudget) || tokenBudget < 0)) {
    throw new RangeError('tokenBudget must be a non-negative safe integer or null');
  }
  if (onOverBudget !== 'warn' && onOverBudget !== 'error') {
    throw new TypeError('onOverBudget must be "warn" or "error"');
  }
  if (onTokenEstimate != null && typeof onTokenEstimate !== 'function') {
    throw new TypeError('onTokenEstimate must be a function');
  }
  let entries = Object.entries(filesDict || {});
  if (Array.isArray(decisions)) {
    const yes = new Set();
    for (const decision of decisions) {
      if (decision && decision.decision === 'yes' && decision.path) yes.add(decision.path);
    }
    entries = entries.filter(([path]) => yes.has(path));
  }
  const env = [];
  for (const [path, content] of entries) {
    env.push(`File: ${path}`);
    env.push('Content:');
    env.push(content);
  }
  const environment = env.join('\n');
  if (tokenBudget !== null || onTokenEstimate) {
    const estimatedTokens = countTokens(environment);
    onTokenEstimate?.(estimatedTokens);
    if (tokenBudget !== null && estimatedTokens > tokenBudget) {
      const message = `Environment is estimated at ${estimatedTokens} tokens, exceeding the budget of ${tokenBudget}. `
        + 'Use filterRelevant to select files for the task.';
      if (onOverBudget === 'error') throw new RangeError(message);
      console.warn(message);
    }
  }
  return environment;
}

function resolveModel(model) {
  return model || getEnv('PATCHLING_MODEL', DEFAULT_MODEL) || DEFAULT_MODEL;
}

function usageFrom(response) {
  const usage = response && response.usage;
  if (!usage) return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const promptTokens = usage.prompt_tokens ?? usage.input_tokens ?? 0;
  const completionTokens = usage.completion_tokens ?? usage.output_tokens ?? 0;
  const totalTokens = usage.total_tokens ?? promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

/**
 * Build the prompt, call the LLM, and extract the unified diff from the
 * ```diff fenced blocks of the response.
 *
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {string} filesContent
 * @param {string} model
 * @param {object} [opts]
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens]
 * @param {string} [opts.apiKey]
 * @param {string} [opts.baseUrl]
 * @param {number} [opts.budgetTokens]
 * @param {Array} [opts.images]
 * @param {(text: string) => void} [opts.onToken] stream callback, called per content delta
 * @param {AbortSignal} [opts.signal] cancels the operation
 * @param {Function} [opts.callLlm]
 * @returns {Promise<{ fullResponse: string, diff: string, promptTokens: number,
 *   completionTokens: number, totalTokens: number }>}
 */
export async function callLlmForDiff(systemPrompt, userPrompt, filesContent, model, opts = {}) {
  const {
    temperature = 1.0,
    maxTokens = null,
    apiKey,
    baseUrl,
    budgetTokens = null,
    images = null,
    onToken = null,
    callLlm = defaultCallLlm,
  } = opts;

  const fullSystemPrompt = systemPrompt + '\n' + diffToolPrompt;

  const effectiveUserPrompt = modelUserPrompt(model, fullSystemPrompt, userPrompt);
  const userText = effectiveUserPrompt + '\n' + filesContent;
  /** @type {string | Array<{type: string, text?: string, image_url?: {url: string}}>} */
  let userContent = userText;
  if (images && images.length) {
    /** @type {Array<{type: string, text?: string, image_url?: {url: string}}>} */
    const blocks = [{ type: 'text', text: userText }];
    for (const image of images) {
      const dataUrl = `data:${image.media_type};base64,${image.data}`;
      blocks.push({ type: 'image_url', image_url: { url: dataUrl } });
    }
    userContent = blocks;
  }

  const messages = [
    { role: 'system', content: fullSystemPrompt },
    { role: 'user', content: userContent },
  ];

  const response = await withSignal(opts.signal, () => callLlm({
    signal: opts.signal,
    apiKey: resolveApiKey(apiKey),
    baseUrl: resolveBaseUrl(baseUrl),
    model,
    messages,
    maxTokens,
    temperature,
    budgetTokens,
    onToken,
  }));

  const { promptTokens, completionTokens, totalTokens } = usageFrom(response);

  let fullResponse = (response.choices[0].message.content || '').trim();
  const [stripped] = swallowReasoning(fullResponse);
  fullResponse = stripped;

  const diff = extractDiffBlocks(fullResponse).join('\n');

  return { fullResponse, diff, promptTokens, completionTokens, totalTokens };
}

/**
 * Generate a git diff from an environment string and a goal.
 *
 * @param {string} environment  the codebase as a string (see buildEnvironment)
 * @param {string} goal         natural-language instruction
 * @param {object} [opts]
 * @param {string} [opts.model]
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens]
 * @param {string} [opts.apiKey]
 * @param {string} [opts.baseUrl]
 * @param {string} [opts.prepend]    text prepended to the system prompt
 * @param {number} [opts.budgetTokens]
 * @param {Array}  [opts.images]
 * @param {(text: string) => void} [opts.onToken] stream callback — when
 *   provided, the LLM response is streamed and this is called once per token
 *   (content delta) as it arrives. Tokens are the raw model output (which may
 *   include prose around the ```diff block); the resolved value is still the
 *   extracted diff.
 * @param {AbortSignal} [opts.signal] cancels the operation
 * @param {Function} [opts.callLlm]  injectable LLM client (for testing)
 * @param {(usage: { promptTokens: number, completionTokens: number,
 *   totalTokens: number }) => void} [opts.onUsage]  optional callback invoked
 *   with token usage after the LLM call completes, so callers can surface
 *   cost/usage without changing the return type of this function.
 * @returns {Promise<string>} the unified diff text
 */
export async function generateDiff(environment, goal, opts = {}) {
  const model = resolveModel(opts.model);
  const prepend = opts.prepend ? opts.prepend + '\n' : '';
  const systemPrompt = prepend + 'Output a full unified git diff into a "```diff" block.';

  const { diff, promptTokens, completionTokens, totalTokens } = await callLlmForDiff(
    systemPrompt,
    goal,
    environment,
    model,
    {
      temperature: opts.temperature ?? 1.0,
      // No default cap: let the model emit its full diff (avoids silent truncation
      // that produces an unparseable diff). Callers may still pass an explicit maxTokens.
      maxTokens: opts.maxTokens ?? null,
      apiKey: opts.apiKey,
      baseUrl: opts.baseUrl,
      budgetTokens: opts.budgetTokens ?? null,
      images: opts.images ?? null,
      onToken: opts.onToken ?? null,
      callLlm: opts.callLlm,
      signal: opts.signal,
    },
  );

  if (typeof opts.onUsage === 'function') {
    opts.onUsage({ promptTokens, completionTokens, totalTokens });
  }

  return diff;
}

/**
 * AI-powered application of a single-file diff. Returns the full LLM response
 * (before think/reasoning stripping).
 *
 * @param {string} filePath
 * @param {string} originalContent
 * @param {string} fileDiff
 * @param {string} model
 * @param {object} [opts]
 * @param {string} [opts.apiKey]
 * @param {string} [opts.baseUrl]
 * @param {boolean} [opts.windowed] the supplied text is a hunk neighborhood
 * @param {string} [opts.extraPrompt] appended to the user prompt
 * @param {number} [opts.maxTokens]
 * @param {(text: string) => void} [opts.onToken] stream callback, called once
 *   per token of the rewritten file as it arrives. Note the streamed text is
 *   the raw model output — `<think>` blocks are only stripped from the final
 *   result by {@link callLlmForApplyWithThink}.
 * @param {AbortSignal} [opts.signal] cancels the operation
 * @param {Function} [opts.callLlm] injectable LLM client (for testing)
 * @returns {Promise<string>}
 */
export async function callLlmForApply(filePath, originalContent, fileDiff, model, opts = {}) {
  const {
    apiKey,
    baseUrl,
    extraPrompt = null,
    maxTokens = null,
    onToken = null,
    callLlm = defaultCallLlm,
  } = opts;

  const systemPrompt = opts.windowed ? applyRegionPrompt : applySystemPrompt;
  let userPrompt = `File: ${filePath}
${opts.windowed ? 'Excerpt' : 'File contents'}:
\`\`\`
${originalContent}
\`\`\`

Diff to apply:
\`\`\`diff
${fileDiff}
\`\`\``;
  userPrompt += `\n\n${applyReminder}`;
  if (extraPrompt) userPrompt += `\n\n${extraPrompt}`;

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: modelUserPrompt(model, systemPrompt, userPrompt) },
  ];

  const response = await withSignal(opts.signal, () => callLlm({
    signal: opts.signal,
    apiKey: resolveApiKey(apiKey),
    baseUrl: resolveBaseUrl(baseUrl),
    model,
    messages,
    maxTokens,
    temperature: 0.0,
    onToken,
  }));
  return response.choices[0].message.content;
}

/**
 * Apply a diff to a single file's content, stripping `<think>` blocks and
 * reasoning preambles from the LLM response.
 *
 * @param {string} filePath
 * @param {string} originalContent
 * @param {string} fileDiff
 * @param {string} model
 * @param {object} [opts]
 * @returns {Promise<string>} the cleaned file content
 */
export async function callLlmForApplyWithThink(filePath, originalContent, fileDiff, model, opts = {}) {
  const applyFn = opts.callLlmForApply || callLlmForApply;
  const fullResponse = await withSignal(opts.signal, () => applyFn(filePath, originalContent, fileDiff, model, opts));
  return stripThinkTags(fullResponse, opts.windowed);
}

/**
 * Apply unified diffs or path-labelled Aider edit blocks to a map of file contents. Handles creations,
 * modifications, and deletions. Returns a new map (the input is not mutated).
 * Deleted files are omitted.
 *
 * Each file is processed in parallel. By default, every file is first applied
 * deterministically (no LLM call) via {@link applyPatchToFile}; only files
 * whose patch does not apply cleanly fall back to AI-powered conflict
 * resolution. A uniquely located hunk sends its neighborhood (up to 60 extra
 * lines on each side). Ambiguous locations use the full file. Set `opts.forceLlm`
 * to skip the deterministic fast path and send every full file to the LLM.
 *
 * When the diff's context lines are not in the file, the model result is
 * checked against the diff's `+`/`-` lines. An indentation shift, or a hunk
 * that matches somewhere other than its `@@` line, still counts as context.
 * A diff name that pairs with a different name already in the file
 * (`user_id` beside `uid`) is rewritten onto the file's name before any
 * model call. A result that copies stale context, deletes any other line,
 * or is empty is discarded. The same edit is then replayed from the `+`/`-`
 * lines (at the file's indent, with those names); if that cannot be done
 * without guessing, this throws instead of writing the file.
 *
 * @param {string} diffText
 * @param {Record<string, string>} files
 * @param {object} [opts]
 * @param {string} [opts.model]
 * @param {string} [opts.apiKey]
 * @param {string} [opts.baseUrl]
 * @param {number} [opts.maxTokens]
 * @param {boolean} [opts.forceLlm] skip the deterministic fast path
 * @param {(text: string, path: string) => void} [opts.onToken] stream
 *   callback for LLM-resolved files. Files are processed concurrently, so
 *   token calls for different files interleave; the second argument is the
 *   file path the token belongs to, letting callers demultiplex. Files taken
 *   by the deterministic fast path emit no tokens (no LLM call is made).
 * @param {number} [opts.concurrency] maximum files processed at once (default 8)
 * @param {AbortSignal} [opts.signal] cancels active requests and skips queued files
 * @param {Function} [opts.callLlmForApply] injectable single-file applier
 * @returns {Promise<Record<string, string>>}
 * @throws {SmartApplyError} when a model rewrite is refused (see above).
 *   Provider and network errors propagate unchanged.
 */
export async function smartapply(diffText, files, opts = {}) {
  return (await runSmartapply(diffText, files, opts, false)).files;
}

/**
 * @typedef {'clean' | 'adapted' | 'llm' | 'deleted'} SmartApplySuccessStatus
 * @typedef {{path: string, status: SmartApplySuccessStatus, error: null} |
 *           {path: string, status: 'failed', error: string}} SmartApplyFileResult
 * @typedef {{files: Record<string, string>, results: SmartApplyFileResult[]}} SmartApplyDetailedResult
 */

/**
 * Apply every parsed file and return its outcome in diff order. Failed paths
 * retain their original contents or stay absent if they were new.
 * @param {string} diffText
 * @param {Record<string, string>} files
 * @param {Parameters<typeof smartapply>[2]} [opts]
 * @returns {Promise<SmartApplyDetailedResult>}
 */
export async function smartapplyDetailed(diffText, files, opts = {}) {
  return runSmartapply(diffText, files, opts, true);
}

/** @returns {Promise<SmartApplyDetailedResult>} */
async function runSmartapply(diffText, files, opts, detailed) {
  const model = resolveModel(opts.model);
  throwIfAborted(opts.signal);
  const concurrency = opts.concurrency === undefined ? 8 : opts.concurrency;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('concurrency must be a positive integer');
  }
  const parsedDiffs = parseDiffPerFile(diffText);
  if (!parsedDiffs.length && readEditBlocks(diffText) !== null) {
    throw new SmartApplyError('smartapply: incomplete or unlabelled edit block');
  }
  const result = new Map(Object.entries(files ?? {}));

  const applyOpts = {
    signal: opts.signal,
    apiKey: opts.apiKey,
    baseUrl: opts.baseUrl,
    maxTokens: opts.maxTokens,
    callLlmForApply: opts.callLlmForApply,
  };

  /** @returns {Promise<SmartApplySuccessStatus>} */
  async function applyFile(path, patch) {
    const original = result.has(path) ? result.get(path) : '';
    if (isDeletionPatch(patch)) {
      result.delete(path);
      return 'deleted';
    }
    // Fast path: try to apply the patch deterministically, no LLM call.
    // A clean hunk wins first. A rename that the diff's context already
    // reveals (`user_id` in the hunk, `uid` in the file) is applied from
    // the +/- lines alone, so the model cannot leave the diff's name behind.
    const block = isParsedEditBlock(patch);
    const clean = (!opts.forceLlm || block) ? applyPatchToFile(original, patch) : null;
    if (block && clean === null) {
      throw new SmartApplyError(`smartapply: SEARCH did not identify a unique target in ${path}`);
    }
    if (!opts.forceLlm) {
      if (clean !== null) {
        result.set(path, clean);
        return 'clean';
      }
      const adapted = applyAdaptedIdentifiers(original, patch);
      if (adapted !== null) {
        result.set(path, adapted);
        return 'adapted';
      }
    }
    // Fallback: the patch did not apply cleanly, let the LLM resolve it.
    // Bind the file path into the stream callback so concurrent per-file
    // streams can be told apart by the caller: onToken(text, path).
    const fileOpts = opts.onToken
      ? { ...applyOpts, onToken: (text) => opts.onToken(text, path) }
      : applyOpts;
    const repair = (source, diff, windowed) =>
      callLlmForApplyWithThink(path, source, diff, model, { ...fileOpts, windowed });
    const cleaned = opts.forceLlm
      ? stripBadOutput(await repair(original, patch, false), original)
      : await repairWithWindows(original, patch, repair);
    if (cleaned === null) {
      throw new SmartApplyError(`smartapply: invalid hunk neighborhood for ${JSON.stringify(path)}`);
    }
    if (block) {
      // The model response cleaner trims the envelope. Keep the edit block's exact bytes.
      if (cleaned.trim() !== clean.trim()) {
        throw new SmartApplyError(`smartapply: model output differs from the edit block for ${path}`);
      }
      result.set(path, clean);
      return 'llm';
    }
    if (!diffOutputViolatesIntent(original, cleaned, patch)) {
      result.set(path, cleaned);
      return 'llm';
    }
    // The model copied stale context or edited a line the diff did not
    // add or remove. Replay only the +/- lines, or refuse the write.
    const intent = applyIntentIgnoringBadContext(original, patch);
    if (intent == null || diffOutputViolatesIntent(original, intent, patch)) {
      throw new SmartApplyError(
        `smartapply: refusing to write ${JSON.stringify(path)}: the model changed lines the diff did not add or remove`,
      );
    }
    result.set(path, intent);
    return 'adapted';
  }

  /** @type {SmartApplyFileResult[]} */
  const results = [];
  await mapLimit(parsedDiffs, concurrency, async ([path, patch], index) => {
    throwIfAborted(opts.signal);
    try {
      const status = await applyFile(path, patch);
      if (detailed) results[index] = { path, status, error: null };
    } catch (reason) {
      throwIfAborted(opts.signal);
      if (!detailed) throw reason;
      const error = reason instanceof Error ? reason.message : String(reason);
      results[index] = { path, status: 'failed', error };
    }
  });
  throwIfAborted(opts.signal);
  return { files: Object.fromEntries(result), results };
}
