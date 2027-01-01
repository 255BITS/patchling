/**
 * Resolve every location against the immutable original before making a call.
 * A null result means the located reply failed validation.
 * @param {string} original
 * @param {string} patch
 * @param {(source: string, diff: string, windowed: boolean) => Promise<string>} repair
 * @returns {Promise<string | null>}
 */
export declare function repairWithWindows(original: string, patch: string, repair: (source: string, diff: string, windowed: boolean) => Promise<string>): Promise<string | null>;
