export type Files = import('./change-session.js').Files;
/** @typedef {import('./change-session.js').Files} Files */
/**
 * Own a file map and a reviewable change. Like useState, initialFiles is read
 * on mount. Call setFiles for manual edits or to replace a loaded project.
 * @param {Files} initialFiles
 * @param {import('./change-session.js').ChangeOptions} [options]
 */
export declare function usePatchling(initialFiles: Files, options?: import('./change-session.js').ChangeOptions): {
    files: import("./change-session.js").Files;
    status: 'idle' | 'generating' | 'preparing' | 'review' | 'applied' | 'undone' | 'error';
    diff: string;
    proposedFiles: import("./change-session.js").Files | null;
    canUndo: boolean;
    error: string;
    /** @param {string} goal */
    generate: (goal: string) => Promise<void>;
    setFiles: (files: import("./change-session.js").Files) => void;
    discard: () => void;
    apply: () => boolean;
    undo: () => boolean;
};
