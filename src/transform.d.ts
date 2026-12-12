/**
 * @typedef {{ round: number, diff: string, error: string | null }} TransformRound
 * @typedef {boolean | string | void} Verdict
 */
/**
 * Generate and apply diffs until the caller verifies the candidate or the round
 * budget runs out. The verifier gets a snapshot. Return true or nothing to pass,
 * false or a diagnostic string to fail, or throw with a diagnostic.
 *
 * @param {Record<string, string>} files
 * @param {string} goal
 * @param {object} options
 * @param {(files: Record<string, string>) => Verdict | Promise<Verdict>} options.verify
 * @param {number} [options.maxRounds=3]
 * @param {AbortSignal} [options.signal] Stop generation, repair, or waiting on verification.
 * @param {Parameters<typeof generateDiff>[2]} [options.generate]
 * @param {Parameters<typeof smartapply>[2]} [options.apply]
 * @returns {Promise<{ files: Record<string, string>, verified: boolean, log: TransformRound[] }>}
 */
export function transform(files: Record<string, string>, goal: string, { verify, maxRounds, generate, apply, signal }: {
    verify: (files: Record<string, string>) => Verdict | Promise<Verdict>;
    maxRounds?: number;
    signal?: AbortSignal;
    generate?: Parameters<typeof generateDiff>[2];
    apply?: Parameters<typeof smartapply>[2];
}): Promise<{
    files: Record<string, string>;
    verified: boolean;
    log: TransformRound[];
}>;
export type TransformRound = {
    round: number;
    diff: string;
    error: string | null;
};
export type Verdict = boolean | string | void;
import { generateDiff } from './gptdiff.js';
import { smartapply } from './gptdiff.js';
