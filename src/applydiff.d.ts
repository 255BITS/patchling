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
 * @typedef {{anchored?: boolean, lookup?: (path: string | null) => string | undefined, ambiguous?: Set<string>}} ParseOptions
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
 * diffs frequently get slightly wrong. The `@@` start line is used only as a
 * hint: the matching position nearest to it wins. A bare `@@` has no hint and
 * must match one position, or be settled by its label or End of File marker.
 * The full block of context and deletion lines must match exactly, so a hunk
 * that does not apply cleanly returns `null` instead of silently corrupting the file.
 *
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null} the patched content, or null if the patch fails
 */
export function applyPatchToFile(originalContent: string, patch: string): string | null;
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
 * Whether the anchored matcher finds the exact old rows of every hunk with the
 * help of an end-of-file marker. applyPatchToFile refuses such a section if the
 * marker and the line number select different copies.
 * @param {string} source
 * @param {string} patch a section which anchoredUpdate applies
 */
export function selectedByMarker(source: string, patch: string): boolean;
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
 * is limited to the named edits. Every surviving line stays in order.
 *
 * @param {string} originalContent
 * @param {string} updatedContent
 * @param {string} patch
 * @returns {boolean}
 */
export function diffOutputViolatesIntent(originalContent: string, updatedContent: string, patch: string): boolean;
/**
 * Apply only the `+`/`-` lines of a patch, ignoring context lines that are
 * not actually in the file.
 *
 * A context or `-` line may match with a uniform indentation shift, and the
 * hunk may sit somewhere other than the hunk header. Added lines are written
 * at that same indent. When drifted context pairs a diff name with the
 * file's own name (`user_id` in the diff, `uid` in the file), `+` lines are
 * rewritten onto those names. Returns null when a `-` line cannot be found
 * even then, when a pure insertion has no matching context to anchor it, or
 * when a body line is ambiguous. Never writes a context line that was not
 * already in the original.
 *
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null}
 */
export function applyIntentIgnoringBadContext(originalContent: string, patch: string): string | null;
/**
 * Deterministic +/- apply that rewrote at least one added identifier onto
 * a name the file already uses. Null when the hunk cannot be anchored or
 * when no identifier changed, so the caller can still ask the model.
 *
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null}
 */
export function applyAdaptedIdentifiers(originalContent: string, patch: string): string | null;
/**
 * Last deterministic smartapply step, shared with Python's apply_changes_only.
 * Each hunk must have a unique best deletion site or sufficiently matching
 * insertion context. An unanchored hunk sends the whole file to the model.
 * @param {string} original
 * @param {string} patch
 * @returns {string | null}
 */
export function applyChangesOnly(original: string, patch: string): string | null;
export function fileLookup(files: Record<string, string>): (path: string | null) => string | undefined;
/**
 * `lookup` returns a file's current text. It settles headers which could also be
 * content, or name a real a/ or b/ directory. `ambiguous` collects unsettled paths.
 */
export type ParseOptions = {
    anchored?: boolean;
    lookup?: (path: string | null) => string | undefined;
    ambiguous?: Set<string>;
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
export type LocatedLine = {
    text: string;
    source: number;
    added: boolean;
};
import { anchorHunks } from './anchored.js';
