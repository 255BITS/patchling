/**
 * LLM completion client for Patchling.
 *
 * Speaks the OpenAI-compatible chat-completions protocol (used by NanoGPT)
 * over `fetch`, so it runs unchanged in the browser and in Node 18+. An
 * Anthropic branch is included for parity with the Python implementation.
 */
/**
 * Opt into direct OpenAI for one operation. Keep the returned secret on the server.
 * @param {object} [opts]
 * @param {string} [opts.apiKey] Defaults to OPENAI_API_KEY
 * @param {string} [opts.model] Defaults to gpt-6-luna
 * @param {string} [opts.reasoningEffort] Independent effort for this operation
 */
export declare function openAIOptions({ apiKey, model, reasoningEffort }?: {
    apiKey?: string;
    model?: string;
    reasoningEffort?: string;
}): {
    apiKey: string;
    baseUrl: string;
    model: string;
    reasoningEffort?: string;
};
/** Recognize the direct endpoint without rerouting proxy paths or other hosts.
 * @param {string} baseUrl
 */
export declare function usesAnthropicMessages(baseUrl: string): boolean;
/**
 * @param {string} baseUrl
 * @returns {string}
 */
declare function domainForUrl(baseUrl: string): string;
/**
 * @param {unknown} reason
 * @param {{ tool_calls?: unknown[], function_call?: unknown, refusal?: unknown }} [part]
 */
export declare function rejectIncompleteReason(reason: unknown, part?: {
    tool_calls?: unknown[];
    function_call?: unknown;
    refusal?: unknown;
}): void;
/**
 * Call a chat-completions endpoint.
 *
 * @param {object} opts
 * @param {string} [opts.apiKey]
 * @param {string} [opts.baseUrl]
 * @param {string} opts.model
 * @param {Array<Record<string, any>>} opts.messages
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.temperature]
 * @param {number} [opts.budgetTokens] Anthropic extended-thinking budget
 * @param {string | null} [opts.reasoningEffort] OpenAI-compatible `reasoning_effort`
 *   (for example `none`, `low` or `xhigh`, depending on the model). Omitted when empty.
 * @param {(text: string) => void} [opts.onToken] when provided, the request is
 *   made with `stream: true` and this is called once per content delta as
 *   tokens arrive. The resolved value keeps the exact non-streaming shape
 *   (`{ choices: [{ message: { content } }], usage }`), so callers work
 *   unchanged. Ignored on the Anthropic branch (which stays non-streaming).
 * @param {AbortSignal} [opts.signal] cancels the request, stream, and retry waits
 * @param {typeof fetch} [opts.fetchImpl] override for testing
 * @param {number} [opts.maxRetries] retries on transient 429/5xx (default 3)
 * @param {number} [opts.retryBaseMs] base backoff in ms (default 1500, exponential, capped 30s)
 * @returns {Promise<{choices: Array<{message: {content: string}}>, usage: object}>}
 */
export declare function callLlm({ apiKey, baseUrl, model, messages, maxTokens, temperature, budgetTokens, reasoningEffort, onToken, signal, fetchImpl, maxRetries, retryBaseMs, }: {
    apiKey?: string;
    baseUrl?: string;
    model: string;
    messages: Array<Record<string, any>>;
    maxTokens?: number;
    temperature?: number;
    budgetTokens?: number;
    reasoningEffort?: string | null;
    onToken?: (text: string) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    maxRetries?: number;
    retryBaseMs?: number;
}): Promise<{
    choices: Array<{
        message: {
            content: string;
        };
    }>;
    usage: object;
}>;
/**
 * Resolve the effective API key, preferring an explicit override then the
 * PATCHLING_LLM_API_KEY environment variable.
 * @param {string} [apiKey]
 * @returns {string | undefined}
 */
export declare function resolveApiKey(apiKey?: string): string | undefined;
/**
 * Resolve the effective base URL, preferring an explicit override then the
 * PATCHLING_LLM_BASE_URL environment variable, then the NanoGPT default.
 * @param {string} [baseUrl]
 * @returns {string}
 */
export declare function resolveBaseUrl(baseUrl?: string): string;
export { domainForUrl };
