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
 * `lookup` returns a file's current text. It settles headers which could also be
 * content, or name a real a/ or b/ directory. `ambiguous` collects unsettled paths.
 * `complete` tells that the text cannot be cut off.
 * @typedef {{anchored?: boolean, lookup?: (path: string | null) => string | undefined, ambiguous?: Set<string>, complete?: boolean}} ParseOptions
 * @param {string} diffText
 * @param {ParseOptions} [options]
 * @returns {Array<[string,string[]]>}
 * @throws {PatchError} Anchored callers never get an empty list for a refused reply.
 */
export function parsePatchGroups(diffText: string, options?: ParseOptions): Array<[string, string[]]>;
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
 * Check a per-file patch for deletion without interpreting literal edit-block content.
 * @param {string} patch
 */
export function isDeletionPatch(patch: string): boolean;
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
 * @returns {Array<{ hint: number, ops: Array<{ kind: string, text: string }>, bare?: boolean, label?: string, atEnd?: boolean }> | null}
 */
export function parsePatchHunks(patch: string): Array<{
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
 *
 * @param {string} originalContent
 * @param {string} updatedContent
 * @param {string} patch
 * @returns {boolean}
 */
export function diffOutputViolatesIntent(originalContent: string, updatedContent: string, patch: string): boolean;
/**
 * Check rows of a model's reply against the added rows of one hunk. `start` is the file
 * row where the run of changes with row `k` begins. `key` is the form to compare.
 * @param {import('./anchored.js').Operation[]} ops
 * @param {DriftIndex} index
 * @returns {(k: number, line: string, start: number, key: (line: string) => string) => boolean}
 */
export function rowCheck(ops: import("./anchored.js").Operation[], index: DriftIndex): (k: number, line: string, start: number, key: (line: string) => string) => boolean;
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
export function fileLookup(files: Record<string, string>): (path: string | null) => string | undefined;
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
 * `lookup` returns a file's current text. It settles headers which could also be
 * content, or name a real a/ or b/ directory. `ambiguous` collects unsettled paths.
 * `complete` tells that the text cannot be cut off.
 */
export type ParseOptions = {
    anchored?: boolean;
    lookup?: (path: string | null) => string | undefined;
    ambiguous?: Set<string>;
    complete?: boolean;
};
/**
 * `trustCounts` reads `++` rows literally in every exactly counted hunk.
 * `additionsCreate` lets anchored additions without old rows create an absent file.
 */
export type ReplayOptions = {
    anchored?: boolean;
    trustCounts?: boolean;
    additionsCreate?: boolean;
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
 */
export type Placement = {
    rows: (number | undefined)[];
    shift: (text: string) => string | null;
};
import { LineIndex } from './line-index.js';
import { anchorHunks } from './anchored.js';
