/**
 * Environment access that works in both Node and the browser.
 *
 * In Node, reads from `process.env`. In the browser there is no `process`, so
 * callers can register overrides (e.g. values obtained via OAuth sign-in)
 * through `setEnv`, which are consulted first.
 *
 * Configuration variables carry the `PATCHLING_` prefix (for example
 * `PATCHLING_MODEL`). The historical `GPTDIFF_` spellings from the project's
 * gptdiff days remain as legacy aliases: when a `PATCHLING_*` variable is
 * unset, its `GPTDIFF_*` spelling is consulted, and the `PATCHLING_`
 * spelling always wins when both are set.
 */
export declare let keyRevision: number;
/**
 * Set an environment-style override (used in the browser where there is no
 * `process.env`). Pass `undefined` to clear an override.
 * @param {string} name
 * @param {string | undefined} value
 */
export declare function setEnv(name: string, value: string | undefined): void;
/**
 * Read an environment variable. Overrides take precedence over `process.env`.
 * `PATCHLING_*` variables also resolve through their legacy `GPTDIFF_*`
 * alias (and vice versa), with the `PATCHLING_` spelling taking precedence.
 * @param {string} name
 * @param {string} [fallback]
 * @returns {string | undefined}
 */
export declare function getEnv(name: string, fallback?: string): string | undefined;
export declare const DEFAULT_MODEL = "tencent/hy4-flash";
export declare const DEFAULT_BASE_URL = "https://nano-gpt.com/api/v1/";
