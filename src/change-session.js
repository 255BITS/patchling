import { buildEnvironment, generateDiff, smartapply } from './gptdiff.js';
import { parseDiffPerFile } from './applydiff.js';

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
export function changedPaths(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(path =>
    !Object.prototype.hasOwnProperty.call(before, path) || !Object.prototype.hasOwnProperty.call(after, path) || before[path] !== after[path]);
}

/** @param {Files} initialFiles */
export function createChangeSession(initialFiles) {
  /** @type {ChangeState} */
  let state = Object.freeze({
    files: Object.freeze({ ...initialFiles }), status: 'idle', diff: '',
    proposedFiles: null, canUndo: false, error: '',
  });
  /** @type {AbortController|null} */
  let activeRun = null;
  /** @type {Files|null} */
  let undoFiles = null;
  const listeners = new Set();

  /** @param {Partial<ChangeState>} changes */
  function update(changes) {
    state = Object.freeze({ ...state, ...changes });
    for (const listener of listeners) listener();
  }

  function cancelRun() {
    const run = activeRun;
    activeRun = null;
    run?.abort();
  }

  function discard() {
    cancelRun();
    update({ status: 'idle', diff: '', proposedFiles: null, error: '' });
  }

  return {
    getSnapshot: () => state,
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** @param {Files} files */
    setFiles(files) {
      if (!changedPaths(state.files, files).length) return;
      cancelRun();
      undoFiles = null;
      update({ files: Object.freeze({ ...files }), status: 'idle', diff: '',
        proposedFiles: null, canUndo: false, error: '' });
    },
    discard,
    /** @param {string} goal @param {ChangeOptions} options */
    async generate(goal, options = {}) {
      cancelRun();
      const run = new AbortController();
      activeRun = run;
      const files = state.files;
      const { apply, onToken, onUsage, ...generateOptions } = options;
      const { model, apiKey, baseUrl, maxTokens } = generateOptions;
      const signal = generateOptions.signal ? AbortSignal.any([run.signal, generateOptions.signal]) : run.signal;
      const applySignal = apply?.signal ? AbortSignal.any([signal, apply.signal]) : signal;
      const applyOptions = { model, apiKey, baseUrl, maxTokens, ...apply, signal: applySignal };
      if (apply?.onToken) {
        applyOptions.onToken = (text, path) => {
          if (activeRun === run && !applySignal.aborted) apply.onToken(text, path);
        };
      }
      update({ status: 'generating', diff: '', proposedFiles: null, error: '' });
      try {
        if (!goal.trim()) throw new Error('Enter a change to generate a diff.');
        const diff = await generateDiff(buildEnvironment(files), goal, {
          ...generateOptions, signal,
          onToken(text) {
            if (activeRun !== run || signal.aborted || state.status !== 'generating') return;
            update({ diff: state.diff + text });
            if (activeRun === run && !signal.aborted) onToken?.(text);
          },
          onUsage(usage) { if (activeRun === run && !signal.aborted) onUsage?.(usage); },
        });
        if (activeRun !== run) return;
        if (!parseDiffPerFile(diff).length) throw new Error('The model returned no applicable diff.');
        update({ status: 'preparing', diff });
        const result = await smartapply(diff, files, applyOptions);
        if (activeRun !== run) return;
        applySignal.throwIfAborted();
        if (!changedPaths(files, result).length) throw new Error('The diff produced no changes.');
        update({ status: 'review', proposedFiles: Object.freeze(result) });
      } catch (error) {
        if (activeRun === run) {
          if (applySignal.aborted) discard();
          else update({
            status: 'error',
            // Failed or truncated streams are not reviewable proposals.
            diff: state.status === 'generating' ? '' : state.diff,
            error: (error instanceof Error ? error.message : String(error)) || 'The request failed.',
          });
        }
      } finally {
        if (activeRun === run) activeRun = null;
      }
    },
    apply() {
      if (state.status !== 'review') return false;
      cancelRun();
      undoFiles = state.files;
      update({ files: state.proposedFiles, status: 'applied', proposedFiles: null, canUndo: true });
      return true;
    },
    undo() {
      if (!undoFiles) return false;
      cancelRun();
      const files = undoFiles;
      undoFiles = null;
      update({ files, status: 'undone', proposedFiles: null, diff: '', canUndo: false, error: '' });
      return true;
    },
  };
}
