/**
 * The changed part of a site, without the context rows around it. In a site of
 * the finished edit, the last added rows count as the point they were added at.
 * @param {Operation[]} ops
 * @param {{start: number, end: number}} site
 * @param {boolean} [finished]
 */
export function changedRows(ops: Operation[], { start, end }: {
    start: number;
    end: number;
}, finished?: boolean): {
    from: number;
    to: number;
};
/**
 * Narrow the sites of a hunk without line numbers. An End of File marker
 * prefers the last line. Otherwise a label found on exactly one line of the
 * file keeps the sites whose changes, `from` to `to`, are in the more deeply
 * indented block below it, or those which hold the label line itself. A lone
 * site below that block is refused. Several stay, so that the hunk is
 * ambiguous. Without such a block every site below the label remains.
 * @template {{start: number, end: number, from?: number, to?: number}} Site
 * @param {Site[]} sites
 * @param {{label?: string, atEnd?: boolean}} hunk
 * @param {LineIndex} index
 * @returns {Site[]}
 */
export function narrowSites<Site extends {
    start: number;
    end: number;
    from?: number;
    to?: number;
}>(sites: Site[], { label, atEnd }: {
    label?: string;
    atEnd?: boolean;
}, index: LineIndex): Site[];
/**
 * The whole result of a hunk can already be there and still hold its old rows.
 * So can added rows without context above or below them. Then the match does not
 * tell whether the file wants the added rows once more.
 * @param {string[]} lines
 * @param {Operation[]} ops
 * @param {{start: number, end: number}} site
 */
export function repeated(lines: string[], ops: Operation[], { start, end }: {
    start: number;
    end: number;
}): {
    start: number;
    end: any;
}[];
/** Whether the source allows comment gaps. Quote balance matters only once one is under consideration. */
export function gapCheck(source: any, lines: any): () => any;
/**
 * The places that hold the old rows of a hunk, and those that hold its whole result. Without a
 * line number its label and End of File flag narrow them. `mislabelled` tells that none is left.
 * @param {LineIndex} index
 * @param {Hunk} hunk
 * @param {{unterminated: boolean, comments: (() => boolean) | null, indexed: boolean}} file
 * @param {number} cursor sites from here on are preferred if there is no line number
 * @returns {{hits: Span[], post: Span[], mislabelled?: boolean}}
 */
export function findSites(index: LineIndex, hunk: Hunk, { unterminated, comments, indexed }: {
    unterminated: boolean;
    comments: (() => boolean) | null;
    indexed: boolean;
}, cursor: number): {
    hits: Span[];
    post: Span[];
    mislabelled?: boolean;
};
/**
 * Models copy blank rows from the prompt that are past the end of the file. Leave out the fewest blank context rows at the
 * end of a hunk, so that the other old rows end at the last line. Null if the hunk fits as it is, or not even then.
 * @param {string[]} lines
 * @param {Operation[]} ops
 * @returns {{start: number, ops: Operation[]} | null}
 */
export function withoutBlankEnd(lines: string[], ops: Operation[]): {
    start: number;
    ops: Operation[];
} | null;
/**
 * Say why the old rows of a hunk are nowhere in the file. The estimate is the closest place.
 * @param {LineIndex} index
 * @param {Operation[]} old
 * @param {Partial<HunkDecision>} record
 */
export function diagnose(index: LineIndex, old: Operation[], record: Partial<HunkDecision>): {
    estimate: {
        start: any;
        end: any;
    };
    gap: boolean;
};
/** @typedef {{ kind: string, text: string, noNewline?: boolean }} Operation */
/** @typedef {{ start: number, end: number, ops?: Operation[] }} Span */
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
 * caller gets all hunks or a refusal, never a partial replacement. It is also
 * refused a hunk if only an end-of-file marker selects one of several copies.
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
export type Span = {
    start: number;
    end: number;
    ops?: Operation[];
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
