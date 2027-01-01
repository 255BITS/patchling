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
export function buildEnvironment(filesDict: Record<string, string>, opts?: {
    decisions?: Array<{
        path?: string;
        decision?: string;
    }>;
    tokenBudget?: number | null;
    onOverBudget?: "warn" | "error";
    onTokenEstimate?: (estimatedTokens: number) => void;
} | Array<{
    path?: string;
    decision?: string;
}>): string;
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
 * @param {string | null} [opts.reasoningEffort] Optional reasoning effort for generation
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
export function callLlmForDiff(systemPrompt: string, userPrompt: string, filesContent: string, model: string, opts?: {
    temperature?: number;
    reasoningEffort?: string | null;
    maxTokens?: number;
    apiKey?: string;
    baseUrl?: string;
    budgetTokens?: number;
    images?: any[];
    onToken?: (text: string) => void;
    signal?: AbortSignal;
    callLlm?: Function;
}): Promise<{
    fullResponse: string;
    diff: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
}>;
/**
 * Retrieve an accepted proposal using GET only. The token counts belong
 * to the original generation. Repeated retrievals report the same usage.
 * @param {string} responseId private value saved by openAIBackground.onAccepted
 * @param {{ apiKey: string, baseUrl: string, signal?: AbortSignal,
 *   completionWindow?: 'soonest'|'2h'|'8h', timeoutMs?: number }} opts
 * @returns {Promise<{ diff: string, promptTokens: number, completionTokens: number, totalTokens: number }>}
 */
export function reconnectOpenAIDiff(responseId: string, opts: {
    apiKey: string;
    baseUrl: string;
    signal?: AbortSignal;
    completionWindow?: "soonest" | "2h" | "8h";
    timeoutMs?: number;
}): Promise<{
    diff: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
}>;
/**
 * Generate a git diff from an environment string and a goal.
 *
 * @param {string} environment  the codebase as a string (see buildEnvironment)
 * @param {string} goal         natural-language instruction
 * @param {object} [opts]
 * @param {string} [opts.model]
 * @param {number} [opts.temperature]
 * @param {string | null} [opts.reasoningEffort] Generation only, e.g. "xhigh" on GPT-6.3 Astra
 * @param {number} [opts.maxTokens]
 * @param {string} [opts.apiKey]
 * @param {string} [opts.baseUrl]
 * @param {{completionWindow?: 'soonest'|'2h'|'8h', timeoutMs?: number,
 *   onAccepted?: (responseId: string) => void | Promise<void>}} [opts.openAIBackground]
 *   Poll one direct OpenAI proposal. Save its private ID in onAccepted before the first poll.
 * @param {string} [opts.prepend]    text prepended to the system prompt
 * @param {number} [opts.budgetTokens]
 * @param {Array}  [opts.images]
 * @param {(text: string) => void} [opts.onToken] stream callback — when
 *   provided, the LLM response is streamed and this is called once per token
 *   (content delta) as it arrives. Tokens are the raw model output (which may
 *   include prose around the ```diff block); the resolved value is still the
 *   extracted diff.
 * @param {AbortSignal} [opts.signal] cancels the operation
 * @param {Function} [opts.callLlm]  a client of your own. It gets `apiKey` only if you pass one.
 * @param {(usage: { promptTokens: number, completionTokens: number,
 *   totalTokens: number }) => void} [opts.onUsage]  optional callback invoked
 *   with token usage after the LLM call completes, so callers can surface
 *   cost/usage without changing the return type of this function.
 * @returns {Promise<string>} the unified diff text
 */
export function generateDiff(environment: string, goal: string, opts?: {
    model?: string;
    temperature?: number;
    reasoningEffort?: string | null;
    maxTokens?: number;
    apiKey?: string;
    baseUrl?: string;
    openAIBackground?: {
        completionWindow?: "soonest" | "2h" | "8h";
        timeoutMs?: number;
        onAccepted?: (responseId: string) => void | Promise<void>;
    };
    prepend?: string;
    budgetTokens?: number;
    images?: any[];
    onToken?: (text: string) => void;
    signal?: AbortSignal;
    callLlm?: Function;
    onUsage?: (usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
    }) => void;
}): Promise<string>;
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
 * @param {string | null} [opts.reasoningEffort] Optional reasoning effort for this repair
 * @param {string} [opts.extraPrompt] appended to the user prompt
 * @param {number} [opts.maxTokens]
 * @param {(text: string) => void} [opts.onToken] stream callback, called once
 *   per token of the rewritten file as it arrives. Note the streamed text is
 *   the raw model output — `<think>` blocks are only stripped from the final
 *   result by {@link callLlmForApplyWithThink}.
 * @param {AbortSignal} [opts.signal] cancels the operation
 * @param {Function} [opts.callLlm] a client of your own. It gets `apiKey` only if you pass one.
 * @returns {Promise<string>}
 */
export function callLlmForApply(filePath: string, originalContent: string, fileDiff: string, model: string, opts?: {
    apiKey?: string;
    baseUrl?: string;
    windowed?: boolean;
    reasoningEffort?: string | null;
    extraPrompt?: string;
    maxTokens?: number;
    onToken?: (text: string) => void;
    signal?: AbortSignal;
    callLlm?: Function;
}): Promise<string>;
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
export function callLlmForApplyWithThink(filePath: string, originalContent: string, fileDiff: string, model: string, opts?: object): Promise<string>;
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
 * to skip the deterministic fast path and send every full file to the LLM, or
 * `opts.localOnly` to work offline and refuse what does not fit.
 *
 * As in Python, a model rewrite that changes lines outside the diff or
 * collapses a nonblank file causes an immediate SmartApplyError. This
 * also applies with forceLlm. The caller's file map is preserved.
 *
 * @param {string} diffText
 * @param {Record<string, string>} files
 * @param {object} [opts]
 * @param {string} [opts.model]
 * @param {string} [opts.apiKey]
 * @param {string} [opts.baseUrl]
 * @param {number} [opts.maxTokens]
 * @param {string | null} [opts.reasoningEffort] Effort for model-assisted repairs only
 * @param {boolean} [opts.forceLlm] skip the deterministic fast path
 * @param {boolean} [opts.localOnly] never ask a model. An edit that no local step can place is refused
 *   as `no_match` or `ambiguous`. Neither a provider nor `callLlmForApply` gets a request.
 * @param {boolean} [opts.anchoredContext] try unique comment gaps and complete postimages before repair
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
export function smartapply(diffText: string, files: Record<string, string>, opts?: {
    model?: string;
    apiKey?: string;
    baseUrl?: string;
    maxTokens?: number;
    reasoningEffort?: string | null;
    forceLlm?: boolean;
    localOnly?: boolean;
    anchoredContext?: boolean;
    onToken?: (text: string, path: string) => void;
    concurrency?: number;
    signal?: AbortSignal;
    callLlmForApply?: Function;
}): Promise<Record<string, string>>;
/**
 * @typedef {'clean' | 'adapted' | 'llm' | 'deleted'} SmartApplySuccessStatus
 * @typedef {{path: string, status: SmartApplySuccessStatus, error: null} |
 *           {path: string, status: 'failed', error: string, code?: import('./patch-syntax.js').PatchErrorCode}} SmartApplyFileResult
 * @typedef {{files: Record<string, string>, results: SmartApplyFileResult[]}} SmartApplyDetailedResult
 */
/**
 * Apply every parsed file and return its outcome in diff order. Failed paths
 * retain their original contents or stay absent if they were new. A failure
 * decided locally, without a model, also has the `code` of a PatchError.
 * @param {string} diffText
 * @param {Record<string, string>} files
 * @param {Parameters<typeof smartapply>[2]} [opts]
 * @returns {Promise<SmartApplyDetailedResult>}
 */
export function smartapplyDetailed(diffText: string, files: Record<string, string>, opts?: Parameters<typeof smartapply>[2]): Promise<SmartApplyDetailedResult>;
/**
 * Thrown by {@link smartapply} when the patch is refused or the model rewrite
 * fails validation. The Python package raises the same error. Provider and
 * network errors propagate unchanged. `code` and `path` match PatchError for
 * a local refusal, and are null for a rejected model rewrite.
 */
export class SmartApplyError extends Error {
    /**
     * @param {string} message
     * @param {{code?: import('./patch-syntax.js').PatchErrorCode | null, path?: string | null}} [refusal]
     */
    constructor(message: string, { code, path }?: {
        code?: import("./patch-syntax.js").PatchErrorCode | null;
        path?: string | null;
    });
    /** @type {import('./patch-syntax.js').PatchErrorCode | null} */
    code: import("./patch-syntax.js").PatchErrorCode | null;
    /** @type {string | null} */
    path: string | null;
}
export type SmartApplySuccessStatus = "clean" | "adapted" | "llm" | "deleted";
export type SmartApplyFileResult = {
    path: string;
    status: SmartApplySuccessStatus;
    error: null;
} | {
    path: string;
    status: "failed";
    error: string;
    code?: import("./patch-syntax.js").PatchErrorCode;
};
export type SmartApplyDetailedResult = {
    files: Record<string, string>;
    results: SmartApplyFileResult[];
};
