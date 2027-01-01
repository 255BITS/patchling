/**
 * Only generateDiff opts into this transport. filterRelevant and smartapply
 * cannot inherit a delayed job through a shared callLlm.
 * @param {Parameters<typeof import('./gptdiff.js').generateDiff>[2]} opts
 * @returns {Function}
 */
export declare function backgroundClient(opts: Parameters<typeof import('./gptdiff.js').generateDiff>[2]): Function;
