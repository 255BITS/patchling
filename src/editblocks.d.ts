/** @typedef {{path: string | null, search: string[] | null, replacement: string, patch: string}} EditBlock */
/**
 * Return null for other diff formats, [] for incomplete edit syntax.
 * Each entry carries a self-contained patch for the existing [path, patch] API.
 * @returns {EditBlock[] | null}
 * @param {string} text
 * @param {boolean} [singleFile] allow bare SEARCH blocks in a single-file applier
 * @param {{text: string, framing: string | null}[]} [patches] collects unified patches. Anchored callers pass it, and then
 *   nothing with an unclear target is ignored and different edit formats cannot be mixed.
 */
export function readEditBlocks(text: string, singleFile?: boolean, patches?: {
    text: string;
    framing: string | null;
}[]): EditBlock[] | null;
/** @param {string} patch Grouped patch emitted by readEditBlocks. */
export function isParsedEditBlock(patch: string): boolean;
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
