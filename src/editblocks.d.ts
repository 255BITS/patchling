/** @typedef {{path: string | null, search: string[] | null, replacement: string, patch: string}} EditBlock */
/**
 * Return null for other diff formats, [] for incomplete edit syntax.
 * Each entry carries a self-contained patch for the existing [path, patch] API.
 * @returns {EditBlock[] | null}
 * @param {string} text
 * @param {boolean} [singleFile] allow bare SEARCH blocks in a single-file applier
 * @param {{text: string, framing: string | null, open: boolean}[]} [patches] collects unified patches. Anchored callers pass it, and then
 *   nothing with an unclear target is ignored and different edit formats cannot be mixed.
 * @param {boolean} [complete] tells that the text cannot be cut off
 */
export function readEditBlocks(text: string, singleFile?: boolean, patches?: {
    text: string;
    framing: string | null;
    open: boolean;
}[], complete?: boolean): EditBlock[] | null;
/** @param {string} patch Grouped patch emitted by readEditBlocks. */
export function isParsedEditBlock(patch: string): boolean;
/**
 * Whether a whole-file block stands for more than it holds. A comment that the
 * file already has is no evidence.
 * @param {string} original
 * @param {EditBlock[]} edits
 */
export function elidesFile(original: string, edits: EditBlock[]): boolean;
/**
 * Use exact lines first. With indentation drift, require one uniform prefix
 * across every nonblank line. Internal spaces (including string literals)
 * remain significant. Two candidate sites at the same tier are ambiguous (false).
 * @param {string[]} lines
 * @param {string[]} search
 * @param {string[]} replacement
 * @returns {{start: number, replacement: string[]} | false | null}
 */
export function locateBlock(lines: string[], search: string[], replacement: string[]): {
    start: number;
    replacement: string[];
} | false | null;
/**
 * Apply all blocks for one file in order, or throw without partial edits.
 * @param {string} original
 * @param {EditBlock[]} edits
 * @returns {string}
 */
export function applyEditBlocks(original: string, edits: EditBlock[]): string;
export const SEARCH: "<<<<<<< SEARCH";
export type EditBlock = {
    path: string | null;
    search: string[] | null;
    replacement: string;
    patch: string;
};
