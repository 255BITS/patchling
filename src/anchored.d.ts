/** @param {string} path */
export function safePath(path: string): boolean;
/** @typedef {{ kind: string, text: string, noNewline?: boolean }} Operation */
/** @typedef {{ hint: number, ops: Operation[], ranges: number[][] | null }} Hunk */
/**
 * @typedef {{
 *   path: string, section: number, hunk: number, ranges: number[][] | null,
 *   status: string, method: string | null, reason: string | null, candidates: number[][],
 *   counts: number[], source?: number[], staged?: number[], source_line?: number, column?: number,
 *   gaps?: { source: number[], patch_row: number }[], gap_ambiguous?: boolean
 * }} HunkDecision
 */
/**
 * A plan stages independently matched hunks. Without a plan the smart
 * caller gets all hunks or a refusal, never a partial replacement.
 * @param {string} source
 * @param {string[]} lines
 * @param {Hunk[]} hunks
 * @param {boolean} unterminated
 * @param {boolean} literal
 * @param {{path: string, section: number, blocked: boolean, hunks: HunkDecision[]}} [plan]
 * @returns {Hunk[] | null}
 */
export function anchorHunks(source: string, lines: string[], hunks: Hunk[], unterminated: boolean, literal: boolean, plan?: {
    path: string;
    section: number;
    blocked: boolean;
    hunks: HunkDecision[];
}): Hunk[] | null;
export type Operation = {
    kind: string;
    text: string;
    noNewline?: boolean;
};
export type Hunk = {
    hint: number;
    ops: Operation[];
    ranges: number[][] | null;
};
export type HunkDecision = {
    path: string;
    section: number;
    hunk: number;
    ranges: number[][] | null;
    status: string;
    method: string | null;
    reason: string | null;
    candidates: number[][];
    counts: number[];
    source?: number[];
    staged?: number[];
    source_line?: number;
    column?: number;
    gaps?: {
        source: number[];
        patch_row: number;
    }[];
    gap_ambiguous?: boolean;
};
