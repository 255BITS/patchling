/** @param {AbortSignal} [signal] */
export declare function throwIfAborted(signal?: AbortSignal): void;
/** Stop waiting on abort, including when an injected client ignores the signal.
 * @template T
 * @param {AbortSignal | undefined} signal
 * @param {() => Promise<T>} start
 * @returns {Promise<T>}
 */
export declare function withSignal<T>(signal: AbortSignal | undefined, start: () => Promise<T>): Promise<T>;
/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export declare function waitForRetry(ms: number, signal?: AbortSignal): Promise<void>;
/**
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<void>} fn
 * @returns {Promise<void>}
 */
export declare function mapLimit<T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void>;
