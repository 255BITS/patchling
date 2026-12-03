/** @typedef {{path: string | null, search: string[] | null, replacement: string, patch: string}} EditBlock */
/**
 * Return null for other diff formats, [] for incomplete edit syntax.
 * Each entry carries a self-contained patch for the existing [path, patch] API.
 * @returns {EditBlock[] | null}
 * @param {string} text
 * @param {boolean} [singleFile] allow bare SEARCH blocks in a single-file applier
 */
export function readEditBlocks(text: string, singleFile?: boolean): EditBlock[] | null;
/** @param {string} patch Grouped patch emitted by readEditBlocks. */
export function isParsedEditBlock(patch: string): boolean;
/**
 * Apply all blocks for one file in order, or return null without partial edits.
 * @param {string} original
 * @param {EditBlock[]} edits
 * @returns {string | null}
 */
export function applyEditBlocks(original: string, edits: EditBlock[]): string | null;
export type EditBlock = {
    path: string | null;
    search: string[] | null;
    replacement: string;
    patch: string;
};
