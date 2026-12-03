/**
 * Resolve every location against the immutable original before making a call.
 * A null result means a located response failed validation; the caller can
 * replay intent or refuse it without issuing a larger model request.
 * @param {string} original
 * @param {string} patch
 * @param {(source: string, diff: string, windowed: boolean) => Promise<string> | string | null} repair
 * @param {boolean} [unwrap] remove model formatting, disabled for deterministic intent replay
 * @returns {Promise<string | null>}
 */
export function repairWithWindows(original: string, patch: string, repair: (source: string, diff: string, windowed: boolean) => Promise<string> | string | null, unwrap?: boolean): Promise<string | null>;
