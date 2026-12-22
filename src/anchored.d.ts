/**
 * Narrow the sites of a hunk without line numbers. An End of File marker
 * prefers the last line. Otherwise a label found on exactly one line of the
 * file selects the only site in the more deeply indented block below it.
 * Failing that, every site below the label remains.
 * @template {{start: number, end: number}} Site
 * @param {Site[]} sites
 * @param {{label?: string, atEnd?: boolean}} hunk
 * @param {LineIndex} index
 * @returns {Site[]}
 */
export function narrowSites<Site extends {
    start: number;
    end: number;
}>(sites: Site[], { label, atEnd }: {
    label?: string;
    atEnd?: boolean;
}, index: LineIndex): Site[];
/** @typedef {{ kind: string, text: string, noNewline?: boolean }} Operation */
/**
 * `bare` marks a header without line numbers. Its label and End of File flag can select a site.
 * @typedef {{ hint: number, ops: Operation[], ranges: number[][] | null, bare?: boolean, label?: string, atEnd?: boolean }} Hunk
 */
/**
 * @typedef {{
 *   path: string, section: number, hunk: number, ranges: number[][] | null,
 *   status: string, method: string | null, reason: string | null, candidates: number[][],
 *   counts: number[], source?: number[], staged?: number[], source_line?: number, column?: number
 * }} HunkDecision
 */
/**
 * A plan stages independently matched hunks. Without a plan the smart
 * caller gets all hunks or a refusal, never a partial replacement.
 * @param {string} source
 * @param {string[]} lines
 * @param {Hunk[]} hunks
 * @param {boolean} unterminated
 * @param {boolean} literal refuse comment gaps, since the patch is exact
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
/**
 * `bare` marks a header without line numbers. Its label and End of File flag can select a site.
 */
export type Hunk = {
    hint: number;
    ops: Operation[];
    ranges: number[][] | null;
    bare?: boolean;
    label?: string;
    atEnd?: boolean;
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
};
import { LineIndex } from './line-index.js';
