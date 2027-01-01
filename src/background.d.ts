/**
 * Retrieve an existing job on the direct endpoint. There is no submission body.
 * @param {string} responseId
 * @param {Parameters<typeof import('./gptdiff.js').reconnectOpenAIDiff>[1]} opts
 */
export function retrieveBackground(responseId: string, opts: Parameters<typeof import("./gptdiff.js").reconnectOpenAIDiff>[1]): Promise<{
    choices: {
        finish_reason: string;
        message: {
            content: string;
        };
    }[];
    usage: any;
}>;
/**
 * Only generateDiff opts into this transport. filterRelevant and smartapply
 * cannot inherit a delayed job through a shared callLlm.
 * @param {Parameters<typeof import('./gptdiff.js').generateDiff>[2]} opts
 * @returns {Function}
 */
export function backgroundClient(opts: Parameters<typeof import("./gptdiff.js").generateDiff>[2]): Function;
