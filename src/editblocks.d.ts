export function filename(label: any): any;
export function namesPath(text: any): any;
/**
 * The file that a label above an edit names. readEditBlocks() accepts fewer forms, since there
 * the label selects the file to write. This one tells that an edit belongs to another file.
 * @param {string} line
 * @param {(path: string) => string | undefined} lookup returns the text of a file in the map
 */
export function labelName(line: string, lookup: (path: string) => string | undefined): string;
export function infoTarget(info: any): any;
/**
 * Whether a block for a whole file would write a diff into it. A patch file may hold one. But if it exists
 * and the block starts with a hunk, that can also be an edit of the patch file.
 * @param {string | undefined} original
 * @param {EditBlock} edit
 * @returns {boolean}
 */
export function writesDiff(original: string | undefined, { path, search, replacement, patch }: EditBlock): boolean;
/**
 * `row` is the line of the reply where the block starts, without the path above it.
 * @typedef {{path: string | null, search: string[] | null, replacement: string, patch: string, row: number}} EditBlock
 */
/**
 * A patch in a reply, from the line `row` up to `end`. `path` is the file that the fence itself names.
 * @typedef {{text: string, framing: string | null, open: boolean, row: number, end: number, path: string | null}} FencedPatch
 */
/**
 * Return null for other diff formats, [] for incomplete edit syntax.
 * Each entry carries a self-contained patch for the existing [path, patch] API.
 * @returns {EditBlock[] | null}
 * @param {string} text
 * @param {boolean} [singleFile] allow bare SEARCH blocks in a single-file applier
 * @param {FencedPatch[]} [patches] collects unified patches. Anchored callers pass it, and then
 *   nothing with an unclear target is ignored and different edit formats cannot be mixed.
 * @param {boolean} [complete] tells that the text cannot be cut off
 * @param {Map<number, string | null>} [fences] collects the lines that open a fence with a diff below a path line, or an uncommon one. The value is
 *   the path if backticks or the info string set it apart from prose.
 */
export function readEditBlocks(text: string, singleFile?: boolean, patches?: FencedPatch[], complete?: boolean, fences?: Map<number, string | null>): EditBlock[] | null;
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
export const REPLACE: ">>>>>>> REPLACE";
export const FENCE: RegExp;
export const EXTENSION: RegExp;
export function isPatchFile(path: any): boolean;
/**
 * A file that stays split across its blocks. Doing that once per block made many small edits to a
 * large file quadratic.
 */
export class BlockFile {
    /** @param {string} text */
    constructor(text: string);
    /** @param {string} text */
    split(text: string): void;
    source: any;
    lines: any;
    get text(): any;
    /** @param {{start: number, replacement: string[]}} match @param {number} count */
    replace({ start, replacement: added }: {
        start: number;
        replacement: string[];
    }, count: number): void;
}
/**
 * `row` is the line of the reply where the block starts, without the path above it.
 */
export type EditBlock = {
    path: string | null;
    search: string[] | null;
    replacement: string;
    patch: string;
    row: number;
};
/**
 * A patch in a reply, from the line `row` up to `end`. `path` is the file that the fence itself names.
 */
export type FencedPatch = {
    text: string;
    framing: string | null;
    open: boolean;
    row: number;
    end: number;
    path: string | null;
};
