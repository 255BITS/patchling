export function hasLiteralCR(patch: any): any;
/**
 * Whether the line endings in the rows of a patch for this file are data. If every line of the file ends the same way,
 * they say nothing, in whatever mixture a model or an editor left them. But they are data if Git wrote the patch and
 * its old rows still end like the file, or if a hunk removes a row and adds it again with another ending.
 * @param {string} patch
 * @param {string | undefined} original
 */
export function readsCR(patch: string, original: string | undefined): any;
export function hasGitIndex(patch: any): any;
export function contentLines(text: any, literalCR: any): any;
/**
 * Parse unified diffs, Aider SEARCH/REPLACE edits, or path-labelled whole-file blocks.
 *
 * Handles file creations (`--- /dev/null`), deletions (`+++ /dev/null` or
 * "deleted file mode"), standard modifications, headerless LLM diffs, and the
 * `*** Begin Patch` envelopes with Add, Update and Delete File directives.
 *
 * @param {string} diffText
 * @returns {Array<[string, string]>} list of [filePath, patch] tuples
 * @throws {PatchError} for ambiguous Git paths, unsupported operations or malformed envelopes
 */
export function parseDiffPerFile(diffText: string): Array<[string, string]>;
/**
 * Every edit in a reply that readReply() refuses, or in the text beside a patch. A patch can also be indented.
 * @param {string} text
 * @param {(path: string | null) => string | undefined} lookup
 */
export function looseEdits(text: string, lookup: (path: string | null) => string | undefined): LooseEdit[];
/**
 * One file section of a reply. Only a caller that reports on each hunk gets the error of a
 * section that cannot be used. `bare` marks hunks without a complete header, as in an Update File.
 * `label` is a line above them that names a file all the same.
 * @typedef {[path: string, patch: string, error?: PatchError | null, bare?: boolean, label?: Label | null]} Section
 * @typedef {{name: string, line: string}} Label
 */
/**
 * What that caller also gets in place of an error. `cutOff` tells that rows can be missing at the
 * end, `fenced` that the patch is the content of fences. `outside` collects the text that belongs to
 * no section, with the number of edits above it. Without another name, a hunk belongs to the file `only`.
 * @typedef {{lookup: (path: string | null) => string | undefined, only: string | null, cutOff: boolean, fenced: boolean,
 *   outside: {before: number, lines: string[]}[]}} Salvage
 */
/**
 * `lookup` returns a file's current text. It settles headers which could also be
 * content, or name a real a/ or b/ directory. `ambiguous` collects unsettled paths.
 * `complete` tells that the text cannot be cut off.
 * @typedef {{anchored?: boolean, lookup?: (path: string | null) => string | undefined, ambiguous?: Set<string>, complete?: boolean,
 *   salvage?: Salvage, onLoose?: () => void}} ParseOptions `onLoose` is called for text that is no part of a diff
 * @param {string} diffText
 * @param {ParseOptions} [options]
 * @returns {Array<[string,string[]]>}
 * @throws {PatchError} Anchored callers never get an empty list for a refused reply.
 */
export function parsePatchGroups(diffText: string, options?: ParseOptions): Array<[string, string[]]>;
export function headerName(path: any): any;
/**
 * Read a reply for a caller that reports on each hunk. Sections stay in order, one for each
 * edit block. One that cannot be used does not stop the others.
 * @param {string} diffText
 * @param {{lookup: (path: string | null) => string | undefined, ambiguous: Set<string>, only: string | null}} options
 *   `only` is the file of hunks and SEARCH blocks that name none.
 * @returns {{sections: Section[], format: 'unified' | 'envelope' | 'blocks', cutOff: boolean,
 *   beside: (LooseEdit & {before: number, follows: string | null})[]}} `beside` holds the edits outside the sections, with the
 *   number of those above them and the file of the last one.
 * @throws {PatchError} if the formats are mixed, or an edit is incomplete or has no usable form
 */
export function readReply(diffText: string, { lookup, ambiguous, only }: {
    lookup: (path: string | null) => string | undefined;
    ambiguous: Set<string>;
    only: string | null;
}): {
    sections: Section[];
    format: "unified" | "envelope" | "blocks";
    cutOff: boolean;
    beside: (LooseEdit & {
        before: number;
        follows: string | null;
    })[];
};
export function hunkOffset(header: any): number;
/**
 * Apply a single-file unified diff or edit block to `originalContent`.
 *
 * Each hunk is located by matching its context+deletion lines against the
 * original rather than trusting the `@@` line numbers, which LLM-generated
 * diffs frequently get slightly wrong. If these lines occur more than once, the
 * `@@` start line has to name one of the copies. A bare `@@` must match one
 * position, or be settled by its label or End of File marker. The full block of
 * context and deletion lines must match exactly, so a hunk that does not apply
 * cleanly returns `null` instead of silently corrupting the file. So does a hunk
 * whose added lines may already be there, or a patch that stops inside a hunk.
 *
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null} the patched content, or null if the patch fails
 */
export function applyPatchToFile(originalContent: string, patch: string): string | null;
/**
 * Like applyPatchToFile, but throws if the added rows may already be there.
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null}
 * @throws {PatchError}
 */
export function applyExact(originalContent: string, patch: string): string | null;
/**
 * Like applyPatchToFile, but a refusal throws and says why.
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string}
 */
export function replayPatch(originalContent: string, patch: string): string;
/**
 * @param {string[]} patchLines
 * @param {boolean} indexed whether a Git index line vouches for the counts
 * @param {ReplayOptions} [options]
 * @param {string} [operation]
 */
export function readHunks(patchLines: string[], indexed: boolean, { anchored, trustCounts }?: ReplayOptions, operation?: string): import("./anchored.js").Hunk[];
/**
 * Locate a hunk at or after `cursor` by its exact old rows.
 * @param {import('./anchored.js').Hunk} hunk
 * @param {LineIndex} index
 * @param {number} cursor
 * @param {boolean} indexed whether to build the index for this search
 * @param {boolean} unterminated whether the file lacks a final line break
 */
export function locateExact(hunk: import("./anchored.js").Hunk, index: LineIndex, cursor: number, indexed: boolean, unterminated: boolean): any;
/**
 * Whether a marker on the last added row removes the final line break. If the last
 * old row is marked in a terminated file, that is a mistake, and so is its copy on
 * the new row. But a diff repeats a row only to change the line break.
 * @param {import('./anchored.js').Operation[]} ops
 * @param {boolean} unterminated whether the file lacks a final line break
 */
export function dropsNewline(ops: import("./anchored.js").Operation[], unterminated: boolean): boolean;
/**
 * @param {string} originalContent
 * @param {string} patch
 * @param {ReplayOptions} [options]
 * @returns {string | null} null only for an anchored hunk without a match, or without an invented row to leave out
 * @throws {PatchError}
 */
export function applySinglePatch(originalContent: string, patch: string, options?: ReplayOptions): string | null;
/**
 * Write out hunks whose old rows are in the file, at the rows that `locate` returns.
 * @param {string} original
 * @param {string[]} lines
 * @param {{hint: number, ops: import('./anchored.js').Operation[]}[]} hunks
 * @param {boolean} literalCR
 * @param {(hunk: any, cursor: number) => number} locate
 */
export function replayHunks(original: string, lines: string[], hunks: {
    hint: number;
    ops: import("./anchored.js").Operation[];
}[], literalCR: boolean, locate: (hunk: any, cursor: number) => number): any;
/**
 * Check a per-file patch for deletion without interpreting literal edit-block content.
 * @param {string} patch
 */
export function isDeletionPatch(patch: string): boolean;
export function sectionKind(patch: any): "edit" | "delete" | "create";
/**
 * Check a parsed section before either deterministic replay or model repair.
 * An explicit creation must not prepend to a populated file. A deletion with
 * hunks must account for every line, including any local additions.
 * @param {string | undefined} original Absent paths are already deleted.
 * @param {string} patch
 * @param {ReplayOptions} [options]
 * @returns {'apply' | 'keep' | 'delete'}
 * @throws {PatchError}
 */
export function checkOperation(original: string | undefined, patch: string, options?: ReplayOptions): "apply" | "keep" | "delete";
/**
 * @param {string | undefined} original
 * @param {string} patch
 * @returns {'apply' | 'keep' | 'delete' | 'conflict'} checkOperation, with every refusal as 'conflict'
 */
export function fileOperation(original: string | undefined, patch: string): "apply" | "keep" | "delete" | "conflict";
/** @param {string} source @param {string} patch @returns {string | null} */
export function anchoredUpdate(source: string, patch: string): string | null;
/**
 * Apply a proposal offline using unique, ordered anchors, exact deletions,
 * narrowly recognized comment gaps and complete postimages. No model calls.
 *
 * The same inputs give the same map, or an error with the same `code`, in the
 * Python and Rust `apply_anchored`.
 * @param {string} diffText
 * @param {Record<string, string>} files
 * @returns {Record<string, string>} A new map. The input is never mutated.
 * @throws {PatchError} on a malformed, unsafe, ambiguous or unresolved edit
 */
export function applyAnchored(diffText: string, files: Record<string, string>): Record<string, string>;
/**
 * @typedef {{files: Record<string, string>, staged: Record<string, string>,
 *   pending: string[], hunks: import('./anchored.js').HunkDecision[]}} AnchoredPlan
 */
/**
 * Preview independently matched hunks without publishing a partial file.
 * Only the hunk records omit source and proposal text. Keep both maps private.
 * @param {string} diffText
 * @param {Record<string, string>} files
 * @returns {AnchoredPlan}
 * @throws {PatchError} on malformed input, unsafe paths or file operation conflicts
 */
export function planAnchored(diffText: string, files: Record<string, string>): AnchoredPlan;
/**
 * Apply a unified diff or path-labelled edit blocks to an in-memory file map.
 *
 * @param {Record<string, string>} files map of path -> content
 * @param {string} diffText unified diff string
 * @returns {{ changed: boolean, files: Record<string, string> }}
 *   `changed` is true iff at least one file was created, modified, or deleted.
 *   `files` is a new map; on failure it equals the input (no partial changes).
 */
export function applyDiff(files: Record<string, string>, diffText: string): {
    changed: boolean;
    files: Record<string, string>;
};
/**
 * Parse the hunks of a single-file patch.
 *
 * Returns null when a body line is ambiguous (`++`, which is either a doubled
 * add marker or a literal line that starts with `+`). A non-standard hunk
 * header with no line numbers is kept and anchored at the start of the file.
 * {@link applyPatchToFile} refuses that header instead; this parser exists so
 * a later intent check can still see the `+`/`-` lines.
 *
 * @param {string} patch
 * @param {string} [original] the file, if the line endings of its rows matter
 * @returns {Array<{ hint: number, ops: Array<{ kind: string, text: string }>, bare?: boolean, label?: string, atEnd?: boolean }> | null}
 */
export function parsePatchHunks(patch: string, original?: string): Array<{
    hint: number;
    ops: Array<{
        kind: string;
        text: string;
    }>;
    bare?: boolean;
    label?: string;
    atEnd?: boolean;
}> | null;
/**
 * Whether `updatedContent` does something other than apply this diff's
 * `+`/`-` lines to `originalContent`.
 *
 * Aligned hunks use file-side additions and deletions, including indentation
 * shifts and identifier translations. For unaligned hunks, fuzzy matching
 * is limited to the named edits. Every surviving line stays in order. An added
 * line follows a renamed name as far as the old rows around it show the new one.
 * A deleted row that the file never had is excused only if the rest is exact.
 *
 * @param {string} originalContent
 * @param {string} updatedContent
 * @param {string} patch
 * @returns {boolean}
 */
export function diffOutputViolatesIntent(originalContent: string, updatedContent: string, patch: string): boolean;
export function replacementBody(text: any): any;
/**
 * Check rows of a model's reply against the added rows of one hunk. `start` is the file
 * row where the run of changes with row `k` begins. `key` is the form to compare.
 * @param {import('./anchored.js').Operation[]} ops
 * @param {DriftIndex} index
 * @returns {(k: number, line: string, start: number, key: (line: string) => string) => boolean}
 */
export function rowCheck(ops: import("./anchored.js").Operation[], index: DriftIndex): (k: number, line: string, start: number, key: (line: string) => string) => boolean;
/**
 * Place the changed rows of one drifted hunk at or after `cursor`. `ops` keeps the file's own
 * rows between the changes, never the stale context. It is missing if the evidence does not
 * settle the names.
 * @param {import('./anchored.js').Hunk | ReturnType<typeof parsePatchHunks>[number]} hunk
 * @param {DriftIndex} index
 * @param {number} cursor
 * @returns {{start?: number, end?: number, rows?: (number | undefined)[], ops?: {kind: string, text: string}[],
 *   names?: [string, string][], places?: number[]} | null} `names` holds each word that was rewritten
 * @throws {PatchError} if the added rows may already be there, since a repair cannot tell either
 */
export function placeDrifted(hunk: import("./anchored.js").Hunk | ReturnType<typeof parsePatchHunks>[number], index: DriftIndex, cursor: number): {
    start?: number;
    end?: number;
    rows?: (number | undefined)[];
    ops?: {
        kind: string;
        text: string;
    }[];
    names?: [string, string][];
    places?: number[];
} | null;
/**
 * The places that a drifted hunk fits equally well, as the rows of its first old row. Empty
 * unless there are several. They explain a refusal and never authorize an edit.
 * @param {import('./anchored.js').Hunk} hunk
 * @param {DriftIndex} index
 * @param {number} cursor
 * @returns {number[]}
 */
export function driftCopies(hunk: import("./anchored.js").Hunk, index: DriftIndex, cursor: number): number[];
/**
 * Last deterministic smartapply step, shared with Python's apply_changes_only.
 * Each hunk must have a unique best deletion site or sufficiently matching
 * insertion context. An unanchored hunk sends the whole file to the model.
 * Throws if the added rows may already be there, since a repair cannot tell either.
 * @param {string} original
 * @param {string} patch
 * @returns {string | null}
 */
export function applyChangesOnly(original: string, patch: string): string | null;
export const END_OF_FILE: "*** End of File";
export const HUNK_HEADER_RE: RegExp;
export const ALREADY_THERE: "already_there";
export function isHunk(line: any): boolean;
export function fileLookup(files: Record<string, string>): (path: string | null) => string | undefined;
export const WORD: RegExp;
export function hasText(text: any): boolean;
/** The other forms in which the looser matchers compare the lines of one file. */
export class DriftIndex extends LineIndex {
    /** @param {string[]} lines @param {boolean} indexed whether many hunks search them */
    constructor(lines: string[], indexed: boolean);
    indexed: boolean;
    /** @type {Map<(line: string) => string, LineIndex>} */
    views: Map<(line: string) => string, LineIndex>;
    /** @param {(line: string) => string} form */
    view(form: (line: string) => string): LineIndex;
    /** @param {(line: string) => string} form @param {string[]} block @param {number} from */
    sites(form: (line: string) => string, block: string[], from: number): Generator<number, void, unknown>;
}
/**
 * One edit in text without a usable structure. `path` is the file that the text names, and `head`
 * the lines that name it. They are `complete` if they are a header that every function can read.
 */
export type LooseEdit = {
    path: string | null;
    head: string[];
    complete: boolean;
    text: string;
};
/**
 * One file section of a reply. Only a caller that reports on each hunk gets the error of a
 * section that cannot be used. `bare` marks hunks without a complete header, as in an Update File.
 * `label` is a line above them that names a file all the same.
 */
export type Section = [path: string, patch: string, error?: PatchError | null, bare?: boolean, label?: Label | null];
/**
 * One file section of a reply. Only a caller that reports on each hunk gets the error of a
 * section that cannot be used. `bare` marks hunks without a complete header, as in an Update File.
 * `label` is a line above them that names a file all the same.
 */
export type Label = {
    name: string;
    line: string;
};
/**
 * What that caller also gets in place of an error. `cutOff` tells that rows can be missing at the
 * end, `fenced` that the patch is the content of fences. `outside` collects the text that belongs to
 * no section, with the number of edits above it. Without another name, a hunk belongs to the file `only`.
 */
export type Salvage = {
    lookup: (path: string | null) => string | undefined;
    only: string | null;
    cutOff: boolean;
    fenced: boolean;
    outside: {
        before: number;
        lines: string[];
    }[];
};
/**
 * `onLoose` is called for text that is no part of a diff
 */
export type ParseOptions = {
    anchored?: boolean;
    lookup?: (path: string | null) => string | undefined;
    ambiguous?: Set<string>;
    complete?: boolean;
    salvage?: Salvage;
    onLoose?: () => void;
};
/**
 * `trustCounts` reads `++` rows literally in every exactly counted hunk.
 * `additionsCreate` lets anchored additions without old rows create an absent file.
 * `inventedRow` leaves out a deleted row that the file never had, and returns null if there is none.
 */
export type ReplayOptions = {
    anchored?: boolean;
    trustCounts?: boolean;
    additionsCreate?: boolean;
    inventedRow?: boolean;
    plan?: Parameters<typeof anchorHunks>[5];
};
export type AnchoredPlan = {
    files: Record<string, string>;
    staged: Record<string, string>;
    pending: string[];
    hunks: import("./anchored.js").HunkDecision[];
};
/**
 * A drifted hunk in place. `rows` holds a file row for each operation: that of an
 * old row, or the one an added row goes above. It is undefined for stale context.
 * `places` holds the row of the first change at every place that competed.
 */
export type Placement = {
    rows: (number | undefined)[];
    shift: (text: string) => string | null;
    places: number[];
};
import { LineIndex } from './line-index.js';
import { PatchError } from './patch-syntax.js';
import { anchorHunks } from './anchored.js';
