/**
 * Opt-in relevance filter for large file maps.
 *
 * For each candidate file, a cheap model sees the contents plus the task and
 * answers "is this file relevant to the task? yes/no". Keep positive answers
 * and uncertain files for review. `smartapply` still wants the full map so files
 * the diff never mentions stay put.
 *
 * Mirrors `filter_relevant` in 255BITS/patchling-py (`cursor/relevance-filter-0192`).
 * Field names are camelCase. Ambiguous answers and per-file errors include the
 * file. An error is attached only when the call throws.
 *
 * Lookup Node builtins only when needed. Browser bundlers also resolve literal
 * dynamic imports, even in functions that only run on Node.
 */
/** Cheap default for yes/no classification. Override with PATCHLING_FILTER_MODEL. */
export declare const DEFAULT_FILTER_MODEL = "tencent/hy4-flash";
/** In-flight classifications per call when `concurrency` is omitted. */
export declare const DEFAULT_FILTER_CONCURRENCY = 8;
/** UTF-8 size cap. `0` or `null` disables it. */
export declare const DEFAULT_FILTER_MAX_BYTES = 200000;
/** Input-token cap (`ceil(code points / 4)`). `0` or `null` disables it. */
export declare const DEFAULT_FILTER_MAX_TOKENS = 12000;
/** Completion cap shared by all yes/no calls. */
export declare const DEFAULT_FILTER_MAX_OUTPUT_TOKENS = 1024;
/** Effort used with DEFAULT_FILTER_MODEL. Hy4 Flash and MiMo 2.6 Flash and Pro support none or high. */
export declare const DEFAULT_FILTER_REASONING_EFFORT = "none";
/**
 * Bumped when the prompt or the yes/no contract changes so an old judgment is
 * not reused. The cache key stringifies this value. `PROMPT_VERSION` is the
 * shared name; `FILTER_PROMPT_VERSION` is the same number.
 */
export declare const PROMPT_VERSION = 4;
export declare const FILTER_PROMPT_VERSION = 4;
/**
 * Lockfiles and generated paths skipped unless `ignore` is `false` or a custom list.
 * Patterns are case-insensitive globs (`**` crosses directories, `*` does not).
 */
export declare const DEFAULT_IGNORE_PATTERNS: string[];
export type RelevanceDecision = {
    /**
     * GPT-6 Luna predicate score for a valid Decisions answer
     */
    probability?: number;
    path: string;
    /**
     * `yes` files go on to generateDiff.
     * Ambiguous answers and errors are `yes`.
     */
    decision: 'yes' | 'no';
    /**
     * short explanation; the cleaned model text when a call was made
     */
    reason: string;
    /**
     * model text before parsing, or null when no call was made
     */
    raw: string | null;
    /**
     * total tokens for the call; 0 when no call was made
     */
    tokens: number;
    promptTokens: number;
    completionTokens: number;
    /**
     * true when this judgment was reused (a cache hit, or a later path in a shared request)
     */
    cached: boolean;
    /**
     *   set when the file was not sent in full. `ignored` is a lockfile or generated path.
     */
    skippedReason: 'binary' | 'oversize' | 'truncated' | 'ignored' | 'kept' | 'budget' | null;
    /**
     * set when the call threw or the answer was empty;
     * the file is still included
     */
    error: string | null;
    /**
     * true when the file was included without a
     * definitive yes/no (empty, malformed, thrown, or a cache failure that
     * blocked a decision)
     */
    failedOpen: boolean;
};
export type FilterRelevantResult = {
    /**
     * `yes` files in input order.
     * Valid UTF-8 bytes are decoded to text, keeping a leading BOM. A binary
     * file kept by policy is the original value, bytes untouched.
     */
    files: Record<string, string | Uint8Array>;
    /**
     * one per input file, in input order
     */
    decisions: RelevanceDecision[];
    model: string;
    /**
     * decisions whose call threw
     */
    errors: RelevanceDecision[];
    /**
     * sum of `tokens` on decisions that were not cache hits
     */
    billedTokens: number;
    billedPromptTokens: number;
    billedCompletionTokens: number;
    /**
     * files included because the call failed, the answer
     * was empty, or the answer was ambiguous
     */
    failedOpen: number;
    /**
     * HTTP 401, 402 or 403 stopped new requests in this batch
     */
    rejectedStatus?: number;
};
export type RelevanceCacheRecord = {
    /**
     * predicate score, threshold independent
     */
    probability?: number;
    decision: 'yes' | 'no';
    reason?: string;
    raw?: string | null;
    tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
    skipped_reason?: 'binary' | 'oversize' | 'truncated' | null;
    error?: string | null;
    failed_open?: boolean;
    cache_key?: string;
    /**
     * effort rejected before a successful retry without it
     */
    rejected_effort?: string;
};
export type CacheClaim = {
    version: number;
    hostname: string;
    pid_scope: string | null;
    pid: number;
    token: string;
    ticket: number;
};
/**
 * In-memory relevance cache with an optional on-disk JSON file.
 *
 * The key is the SHA-256 of the exact classification inputs, length-prefixed
 * in this order: prompt version, model, output-token limit, reasoning effort
 * actually sent, task, path, mode (`full`, `truncated`, or `binary`), the
 * preview note (or `""`), and the content actually sent. Two paths never
 * share a key, even when their contents match. A full file and a preview
 * truncated to the same bytes do not share a key either.
 */
export declare class RelevanceCache {
    path: string;
    /** @type {Record<string, RelevanceCacheRecord>} */
    _entries: Record<string, RelevanceCacheRecord>;
    /** @type {Promise<void> | null} */
    _loadPromise: Promise<void> | null;
    /** @type {Map<string, RelevanceCacheRecord>} */
    _dirty: Map<string, RelevanceCacheRecord>;
    /** @type {Promise<void>} */
    _flushPromise: Promise<void>;
    /**
     * @param {string} [path] JSON file. Omit for memory only.
     *   Relative paths use the working directory at construction.
     *   Loaded on the first read. Corrupt files are ignored.
     */
    constructor(path?: string);
    /**
     * SHA-256 hex of the length-prefixed classification inputs.
     * Each field is its UTF-8 bytes, written as `byteLength`, a colon, the
     * bytes, and a newline. Field order: prompt version, model, output-token
     * limit, reasoning effort actually sent (`""` when omitted or rejected),
     * task, path, mode (`full`, `truncated`, or `binary`), note (or `""`),
     * content.
     * @param {object} fields
     * @param {string} fields.model
     * @param {string} [fields.intent] task text
     * @param {string} [fields.task] task text when `intent` is omitted
     * @param {string} fields.path
     * @param {string} fields.content body sent to the model, after truncation
     * @param {'full' | 'truncated' | 'binary'} [fields.mode] default `full`
     * @param {string} [fields.note] exact preview note, or empty
     * @param {number} [fields.maxOutputTokens]
     * @param {string | null} [fields.reasoningEffort] model default unless supplied, `null` for omission
     * @param {number | string} [fields.promptVersion]
     * @returns {Promise<string>}
     */
    static makeKey(fields: {
        model: string;
        intent?: string;
        task?: string;
        path: string;
        content: string;
        mode?: 'full' | 'truncated' | 'binary';
        note?: string;
        maxOutputTokens?: number;
        reasoningEffort?: string | null;
        promptVersion?: number | string;
    }): Promise<string>;
    /**
     * @param {string} key
     * @returns {Promise<RelevanceCacheRecord | undefined>}
     */
    get(key: string): Promise<RelevanceCacheRecord | undefined>;
    /**
     * @param {string} key
     * @param {RelevanceCacheRecord} record
     * @returns {Promise<void>}
     */
    put(key: string, record: RelevanceCacheRecord): Promise<void>;
    /**
     * Alias of {@link put} so a `{ get, set }` cache and a `RelevanceCache` share a shape.
     * @param {string} key
     * @param {RelevanceCacheRecord} record
     * @returns {Promise<void>}
     */
    set(key: string, record: RelevanceCacheRecord): Promise<void>;
    /** Merge this writer's dirty entries into the latest version-1 JSON atomically. */
    flush(): Promise<void>;
    /** @returns {Promise<void>} */
    _flush(): Promise<void>;
    /** @returns {Promise<void>} */
    load(): Promise<void>;
    /** @returns {Promise<void>} */
    _load(): Promise<void>;
}
/**
 * Fresh in-memory cache. Pass one instance as `cache` to share it across calls.
 * @returns {RelevanceCache}
 */
export declare function createMemoryCache(): RelevanceCache;
/**
 * Parse a yes/no relevance answer.
 *
 * Think tags, one fenced block, and chain-of-thought reasoning are removed
 * first. Whitespace, quotes, markdown bold or backticks, and one `Answer:`
 * or `Decision:` prefix are wrappers. Wrappers may sit on the decision word
 * itself when a reason follows (`**no** unrelated`, `"no" unrelated`). The
 * first token must then be exactly `yes` or `no`, and the next character
 * must be the end of the string, whitespace, or one of `. , ! : ; )`.
 * Anything else is malformed (`null`); callers include the file and do not
 * cache it.
 *
 * @param {unknown} raw
 * @returns {{ decision: 'yes' | 'no' | null, cleaned: string }}
 */
export declare function parseRelevanceAnswer(raw: unknown): {
    decision: 'yes' | 'no' | null;
    cleaned: string;
};
/**
 * Code-point stand-in for a tokenizer. Empty text is 0. Otherwise
 * `ceil(codePoints / 4)`. A surrogate pair counts as one code point.
 * @param {string} text
 * @returns {number}
 */
export declare function countTokens(text: string): number;
/**
 * UTF-8 prefix cut on a code-point boundary. Never emits U+FFFD: a character
 * that does not fit entirely inside `maxBytes` is dropped.
 * @param {string} text
 * @param {number} maxBytes
 * @returns {string}
 */
export declare function truncateUtf8(text: string, maxBytes: number): string;
/**
 * True when `content` looks like a binary file (NUL, invalid UTF-8, or a
 * dense run of non-text controls). The whole payload is validated. A tail
 * is kept only when it is a truncated but still-legal UTF-8 character at
 * the exact end of the sample (`0x61 0xC3` and `0x61 0xE0 0xA0` are `"a"`).
 * A lead that cannot start a character, a continuation outside 80-BF, or a
 * second byte outside its range (E0 is A0-BF, ED is 80-9F, F0 is 90-BF,
 * F4 is 80-8F) is binary. A non-empty buffer that decodes to empty text is
 * binary.
 * Non-text values other than byte arrays are not binary;
 * {@link filterRelevant} rejects them when it coerces the file.
 * @param {unknown} content
 * @returns {boolean}
 */
export declare function isBinaryContent(content: unknown): boolean;
/**
 * @param {string} filePath
 * @param {string[]} patterns
 * @returns {boolean}
 */
export declare function isIgnoredPath(filePath: string, patterns?: string[]): boolean;
/**
 * Avoid classifying pins and individual files that cannot fit beside them.
 * Pass keepPaths and budgetExclusions to filterRelevant, then selectSources
 * with the original snapshot, budget and keep list. The optional files
 * still compete for the remaining space after filtering. No model calls.
 *
 * @param {Record<string, string>} files Eligible UTF-8 text snapshot.
 * @param {{budgetBytes: number, keep?: readonly string[]}} options
 * @returns {{keepPaths: string[], budgetExclusions: string[], requiredBytes: number}}
 */
export declare function planSourceFilter(files: Record<string, string>, { budgetBytes, keep }: {
    budgetBytes: number;
    keep?: readonly string[];
}): {
    keepPaths: string[];
    budgetExclusions: string[];
    requiredBytes: number;
};
/**
 * Fit a filtered UTF-8 text snapshot into a generation budget locally.
 * Reserve required paths and uncertain answers first. Rank other yes
 * answers by probability, preserving decision order on ties. Keep complete
 * files in the original snapshot order. Each file includes its header
 * and one LF, matching the Python CLI's --filter-budget-bytes.
 *
 * Use the original snapshot for applying edits. A required path can omit
 * its classification if the caller has already cleared it for inclusion.
 * An explicit ignore, binary or oversize exclusion cannot be overridden.
 *
 * @param {Record<string, string>} files Original eligible text snapshot.
 * @param {ReadonlyArray<Pick<RelevanceDecision, 'path'|'decision'> & Partial<RelevanceDecision>>} decisions
 * @param {{budgetBytes: number, keep?: readonly string[]}} options
 * @returns {{files: Record<string, string>, sourceBytes: number}}
 */
export declare function selectSources(files: Record<string, string>, decisions: ReadonlyArray<Pick<RelevanceDecision, 'path' | 'decision'> & Partial<RelevanceDecision>>, { budgetBytes, keep }: {
    budgetBytes: number;
    keep?: readonly string[];
}): {
    files: Record<string, string>;
    sourceBytes: number;
};
/**
 * Snake_case option names, mapped to what to pass in JavaScript. Covers
 * every keyword of patchling-py `filter_relevant(...)` (files, task, model,
 * concurrency and cache share their names), plus snake_case spellings of
 * JS-only options. Without this guard they are ignored silently.
 */
export declare const SNAKE_CASE_OPTIONS: Readonly<{
    api_key: "use apiKey";
    keep_paths: "use keepPaths";
    budget_exclusions: "use budgetExclusions";
    base_url: "use baseUrl";
    max_bytes: "use maxBytes";
    max_tokens: "use maxTokens";
    on_oversize: "use onOversize";
    on_binary: "use onBinary";
    max_output_tokens: "use maxOutputTokens";
    skip_patterns: "use ignore (an array replaces DEFAULT_IGNORE_PATTERNS; [] or false classifies every path)";
    max_attempts: "use retries, which counts extra attempts: retries = max_attempts - 1";
    retry_backoff: "use retryBaseMs, in milliseconds: retryBaseMs = retry_backoff * 1000";
    sleep: "not supported in JS; backoff uses timers. In tests pass retryBaseMs: 0 to skip the waits";
    call_llm: "use callLlm";
    on_decision: "use onDecision";
    reasoning_effort: "use reasoningEffort";
    retry_base_ms: "use retryBaseMs";
}>;
/**
 * Ask a cheap model which files are relevant to `task`.
 *
 * `files` is a `{ path: content }` map (string or byte array). The returned
 * `files` map keeps positive answers, uncertain results and files included
 * by policy, in input order. It forwards full contents even when the model
 * saw a truncated preview. Check `failedOpen` and review `decisions`, which
 * has one entry per input file.
 *
 * `cache` is a {@link RelevanceCache}, a filesystem path (memory plus that
 * JSON file), `true` or omitted (a fresh in-memory cache for this call), or
 * `null` / `false` (disabled). The cache key hashes the prompt version, model,
 * output-token limit, the reasoning effort actually sent, task, path, mode,
 * preview note, and the body that was sent. A cache read failure is a miss.
 * A cache write failure is logged and the run continues. Each path is
 * classified on its own, including paths whose contents match.
 *
 * Binary files and files over `maxBytes` / `maxTokens` are not sent in full.
 * `onBinary` and `onOversize` are `include` (keep, no model call), `exclude`
 * (drop, no model call), or `truncate` (ask about a truncated or redacted
 * preview). Pass `0` or `null` for `maxBytes` or `maxTokens` to disable that
 * limit. Credentials resolve the same way as the rest of the library.
 *
 * @param {Record<string, string | Uint8Array>} files
 * @param {string} task
 * @param {object} [opts]
 * @param {string} [opts.model] `PATCHLING_FILTER_MODEL`, else {@link DEFAULT_FILTER_MODEL}
 * @param {number} [opts.concurrency] max in-flight calls (default {@link DEFAULT_FILTER_CONCURRENCY})
 * @param {RelevanceCache | string | boolean | null | { get: Function, put?: Function, set?: Function }} [opts.cache]
 * @param {number | null} [opts.maxBytes] UTF-8 cap; `0` or `null` disables; default {@link DEFAULT_FILTER_MAX_BYTES}
 * @param {number | null} [opts.maxTokens] input-token cap; `0` or `null` disables; default {@link DEFAULT_FILTER_MAX_TOKENS}
 * @param {'include' | 'exclude' | 'truncate'} [opts.onOversize] default `truncate`
 * @param {'include' | 'exclude' | 'truncate'} [opts.onBinary] default `exclude`
 * @param {number} [opts.maxOutputTokens] completion cap (default {@link DEFAULT_FILTER_MAX_OUTPUT_TOKENS})
 * @param {string | null} [opts.reasoningEffort] defaults to `none` for Hy4 Flash and MiMo 2.6 Flash and Pro, `low` otherwise. Pass `null` to omit it.
 * @param {number} [opts.retries] extra attempts after a timeout, HTTP 5xx, or a billing-reservation error (default 2). A 4xx that names `reasoning_effort` is retried once without that parameter and does not consume one of these attempts.
 * @param {number} [opts.retryBaseMs] backoff base in ms (default 200, doubles, capped at 30s)
 * @param {boolean | string[] | null} [opts.ignore] lockfile and generated-file patterns.
 *   `true` or omitted uses {@link DEFAULT_IGNORE_PATTERNS}. `false` or `null` classifies every path.
 *   An array replaces the default list.
 * @param {(decision: RelevanceDecision) => void} [opts.onDecision] called as each file finishes (completion order)
 * @param {string} [opts.apiKey] `PATCHLING_LLM_API_KEY` when omitted
 * @param {'chat' | 'decisions'} [opts.api] Default chat. Decisions uses OPENAI_API_KEY and the direct OpenAI endpoint.
 * @param {number} [opts.threshold] Keep Decisions scores at or above this threshold (default 0.1).
 * @param {readonly string[]} [opts.keepPaths] Include exact eligible paths without scoring.
 * @param {readonly string[]} [opts.budgetExclusions] Skip exact paths too large to fit. See planSourceFilter.
 * @param {string} [opts.baseUrl] `PATCHLING_LLM_BASE_URL` when omitted
 * @param {AbortSignal} [opts.signal] cancels classification and retry waits
 * @param {Function} [opts.callLlm] injectable client (tests)
 * @returns {Promise<FilterRelevantResult>}
 * @throws {TypeError} when an option uses the Python snake_case name (`on_binary`, `max_bytes`, ...)
 */
export declare function filterRelevant(files: Record<string, string | Uint8Array>, task: string, opts?: {
    model?: string;
    concurrency?: number;
    cache?: RelevanceCache | string | boolean | null | {
        get: Function;
        put?: Function;
        set?: Function;
    };
    maxBytes?: number | null;
    maxTokens?: number | null;
    onOversize?: 'include' | 'exclude' | 'truncate';
    onBinary?: 'include' | 'exclude' | 'truncate';
    maxOutputTokens?: number;
    reasoningEffort?: string | null;
    retries?: number;
    retryBaseMs?: number;
    ignore?: boolean | string[] | null;
    onDecision?: (decision: RelevanceDecision) => void;
    apiKey?: string;
    api?: 'chat' | 'decisions';
    threshold?: number;
    keepPaths?: readonly string[];
    budgetExclusions?: readonly string[];
    baseUrl?: string;
    signal?: AbortSignal;
    callLlm?: Function;
}): Promise<FilterRelevantResult>;
/**
 * One-screen summary of a filter pass. Per-file lines when `verbose`.
 * @param {FilterRelevantResult} result
 * @param {boolean} [verbose]
 * @returns {string}
 */
export declare function formatFilterSummary(result: FilterRelevantResult, verbose?: boolean): string;
/**
 * Write the filter result as JSON so callers can inspect every decision.
 * Decision fields stay camelCase. `files` is the list of kept paths.
 * @param {FilterRelevantResult} result
 * @param {string} path
 * @returns {Promise<void>}
 */
export declare function dumpDecisions(result: FilterRelevantResult, path: string): Promise<void>;
