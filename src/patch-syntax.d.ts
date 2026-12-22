/** @param {string} text */
export function trimStart(text: string): string;
/** @param {string} text */
export function trimEnd(text: string): string;
/**
 * The one line ending used by every line, or null for mixed framing.
 * The last line may be unterminated.
 * @param {string} text
 */
export function lineFraming(text: string): "\r" | "\n" | "\r\n";
/**
 * Match the two header lines of a file. A CR left by mixed framing is not part of them.
 * @param {string[]} lines
 * @param {number} i
 * @returns {[RegExpExecArray, RegExpExecArray] | null}
 */
export function headerPair(lines: string[], i: number): [RegExpExecArray, RegExpExecArray] | null;
/** Whether joining this path to a directory can leave that directory. @param {string} path */
export function escapesRoot(path: string): boolean;
/** The portable path rule. @param {string} path */
export function safePath(path: string): boolean;
/**
 * The default rule for in-memory maps. A caller's own keys may be unusual,
 * but a patch may never reach a Git directory.
 * @param {string} path
 * @param {boolean} known whether the caller's map already holds this key
 */
export function safeMapPath(path: string, known: boolean): boolean;
/** @param {string} caller @param {unknown} diffText @param {unknown} files */
export function checkArguments(caller: string, diffText: unknown, files: unknown): void;
/** Lexical rules, path rules and the error type shared by every patch parser and matcher. */
/** @typedef {'invalid_patch' | 'unsafe_path' | 'missing_file' | 'already_exists' | 'incomplete_deletion' | 'no_match' | 'ambiguous'} PatchErrorCode */
/** A refused patch. `code` is stable across the JavaScript, Python and Rust executors. Message text is not. */
export class PatchError extends SyntaxError {
    /**
     * @param {string} message
     * @param {{code?: PatchErrorCode, path?: string | null, reason?: string | null, section?: number | null, hunk?: number | null}} [details]
     */
    constructor(message: string, { code, path, reason, section, hunk }?: {
        code?: PatchErrorCode;
        path?: string | null;
        reason?: string | null;
        section?: number | null;
        hunk?: number | null;
    });
    /** @type {PatchErrorCode} */
    code: PatchErrorCode;
    /** The affected file, when known. @type {string | null} */
    path: string | null;
    /** The plan's hunk reason. @type {string | null} */
    reason: string | null;
    /** One-based section of this path. @type {number | null} */
    section: number | null;
    /** One-based hunk of the section. @type {number | null} */
    hunk: number | null;
}
export function trim(text: string): string;
export function startsFile(lines: string[], i: number): boolean;
export function startsPatch(lines: string[], i: number): boolean;
export type PatchErrorCode = "invalid_patch" | "unsafe_path" | "missing_file" | "already_exists" | "incomplete_deletion" | "no_match" | "ambiguous";
