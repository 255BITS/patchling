/** Lexical rules, path rules and the error type shared by every patch parser and matcher. */
export type PatchErrorCode = 'invalid_patch' | 'unsafe_path' | 'missing_file' | 'already_exists' | 'incomplete_deletion' | 'no_match' | 'ambiguous';
/** @typedef {'invalid_patch' | 'unsafe_path' | 'missing_file' | 'already_exists' | 'incomplete_deletion' | 'no_match' | 'ambiguous'} PatchErrorCode */
/** A refused patch. `code` is stable across the JavaScript, Python and Rust executors. Message text is not. */
export declare class PatchError extends SyntaxError {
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
}
/** @param {string} text */
export declare function trimStart(text: string): string;
/** @param {string} text */
export declare function trimEnd(text: string): string;
/** @param {string} text */
export declare const trim: (text: string) => string;
/**
 * The one line ending used by every line, or null for mixed framing.
 * The last line may be unterminated.
 * @param {string} text
 */
export declare function lineFraming(text: string): "\n" | "\r" | "\r\n";
/**
 * Match the two header lines of a file. A CR left by mixed framing is not part of them.
 * @param {string[]} lines
 * @param {number} i
 * @returns {[RegExpExecArray, RegExpExecArray] | null}
 */
export declare function headerPair(lines: string[], i: number): [RegExpExecArray, RegExpExecArray] | null;
/** @param {string[]} lines @param {number} i */
export declare const startsFile: (lines: string[], i: number) => boolean;
/** @param {string[]} lines @param {number} i */
export declare const startsPatch: (lines: string[], i: number) => boolean;
/** Whether joining this path to a directory can leave that directory. @param {string} path */
export declare function escapesRoot(path: string): boolean;
/** The portable path rule. @param {string} path */
export declare function safePath(path: string): boolean;
/**
 * The default rule for in-memory maps. A caller's own keys may be unusual,
 * but a patch may never reach a Git directory.
 * @param {string} path
 * @param {boolean} known whether the caller's map already holds this key
 */
export declare function safeMapPath(path: string, known: boolean): boolean;
/** @param {string} caller @param {unknown} diffText @param {unknown} files */
export declare function checkArguments(caller: string, diffText: unknown, files: unknown): void;
