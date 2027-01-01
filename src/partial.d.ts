/**
 * What happened to one hunk. All lines are one-based lines of the returned file.
 * @typedef {object} HunkReport
 * @property {string | null} path the file, or null if the reply does not name it
 * @property {number} index the number of the hunk among those for this path, from 1
 * @property {string} text the hunk as it stands in the reply, without a final line break
 * @property {'applied' | 'already_there' | 'refused'} status
 * @property {PartialMethod | null} method the loosest method it needed. Also set for the reason `not_accepted`.
 * @property {number | null} line where its first line is now
 * @property {number | null} declared the line that its header names, moved along with the edits above it
 * @property {number | null} offset how far below the declared line it fitted, or null without a line number
 * @property {number[]} places every line where it could go, so that a caller can choose one
 * @property {[old: string, now: string][]} names the names rewritten in its added lines, as [old, new]
 * @property {import('./patch-syntax.js').PatchErrorCode | null} code the stable code of a refusal
 * @property {string | null} reason the stable reason of a refusal
 * @property {string | null} message the same in a sentence, which can change
 */
/**
 * @typedef {object} PartialResult
 * @property {Record<string, string>} files a new map with every applied hunk
 * @property {HunkReport[]} hunks one report for each hunk, in the order of the reply
 * @property {string} refusedPatch the refused hunks as a patch for `files`, or an empty string
 */
/**
 * Apply each hunk of a diff or model reply that fits, and report on every one.
 * It works offline. A hunk that could go to several places is refused.
 * @param {string} diffText
 * @param {Record<string, string>} files
 * @param {{accept?: PartialMethod[]}} [options] `accept` lists the methods besides `exact` that may place a hunk.
 *   The default is `whitespace`, `names` and `context`.
 * @returns {PartialResult} The input is never mutated.
 * @throws {TypeError} for arguments of the wrong type or an unknown method
 */
export function applyPartial(diffText: string, files: Record<string, string>, { accept }?: {
    accept?: PartialMethod[];
}): PartialResult;
/**
 * What happened to one hunk. All lines are one-based lines of the returned file.
 */
export type HunkReport = {
    /**
     * the file, or null if the reply does not name it
     */
    path: string | null;
    /**
     * the number of the hunk among those for this path, from 1
     */
    index: number;
    /**
     * the hunk as it stands in the reply, without a final line break
     */
    text: string;
    status: "applied" | "already_there" | "refused";
    /**
     * the loosest method it needed. Also set for the reason `not_accepted`.
     */
    method: PartialMethod | null;
    /**
     * where its first line is now
     */
    line: number | null;
    /**
     * the line that its header names, moved along with the edits above it
     */
    declared: number | null;
    /**
     * how far below the declared line it fitted, or null without a line number
     */
    offset: number | null;
    /**
     * every line where it could go, so that a caller can choose one
     */
    places: number[];
    /**
     * the names rewritten in its added lines, as [old, new]
     */
    names: [old: string, now: string][];
    /**
     * the stable code of a refusal
     */
    code: import("./patch-syntax.js").PatchErrorCode | null;
    /**
     * the stable reason of a refusal
     */
    reason: string | null;
    /**
     * the same in a sentence, which can change
     */
    message: string | null;
};
export type PartialResult = {
    /**
     * a new map with every applied hunk
     */
    files: Record<string, string>;
    /**
     * one report for each hunk, in the order of the reply
     */
    hunks: HunkReport[];
    /**
     * the refused hunks as a patch for `files`, or an empty string
     */
    refusedPatch: string;
};
/**
 * A report with its rows still counted from zero. `declared` is the row that the header names.
 */
export type Item = {
    report: HunkReport;
    row: number | null;
    places: number[];
    declared: number | null;
    header: string | null;
    body: string[];
    hunk: import("./anchored.js").Hunk | null;
};
/**
 * A changed part of a file. `to` is exclusive, `added` the number of rows that replace it.
 */
export type Region = {
    from: number;
    to: number;
    added: number;
};
export type PartialMethod = "exact" | "whitespace" | "names" | "context" | "line_number";
