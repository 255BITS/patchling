/** @typedef {Readonly<Record<string, string>>} Files */
/**
 * Generation options also supply the default model, key and endpoint for
 * smartapply. Override those independently with the nested apply options.
 * @typedef {NonNullable<Parameters<typeof generateDiff>[2]> & {
 *   apply?: Parameters<typeof smartapply>[2]
 * }} ChangeOptions
 */
/**
 * @typedef {object} ChangeState
 * @property {Files} files
 * @property {'idle'|'generating'|'preparing'|'review'|'applied'|'undone'|'error'} status
 * @property {string} diff Raw stream during generation, then the extracted diff.
 * @property {Files|null} proposedFiles Exact result of smartapply awaiting approval.
 * @property {boolean} canUndo
 * @property {string} error
 */
/** @param {Files} before @param {Files} after */
export function changedPaths(before: Files, after: Files): string[];
/** @param {Files} initialFiles */
export function createChangeSession(initialFiles: Files): {
    getSnapshot: () => ChangeState;
    /** @param {() => void} listener */
    subscribe(listener: () => void): () => void;
    /** @param {Files} files */
    setFiles(files: Files): void;
    discard: () => void;
    /** @param {string} goal @param {ChangeOptions} options */
    generate(goal: string, options?: ChangeOptions): Promise<void>;
    apply(): boolean;
    undo(): boolean;
};
export type Files = Readonly<Record<string, string>>;
/**
 * Generation options also supply the default model, key and endpoint for
 * smartapply. Override those independently with the nested apply options.
 */
export type ChangeOptions = NonNullable<Parameters<typeof generateDiff>[2]> & {
    apply?: Parameters<typeof smartapply>[2];
};
export type ChangeState = {
    files: Files;
    status: "idle" | "generating" | "preparing" | "review" | "applied" | "undone" | "error";
    /**
     * Raw stream during generation, then the extracted diff.
     */
    diff: string;
    /**
     * Exact result of smartapply awaiting approval.
     */
    proposedFiles: Files | null;
    canUndo: boolean;
    error: string;
};
import { generateDiff } from './gptdiff.js';
import { smartapply } from './gptdiff.js';
