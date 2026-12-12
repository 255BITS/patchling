import { useEffect, useState, useSyncExternalStore } from 'react';
import { createChangeSession } from './change-session.js';

/** @typedef {import('./change-session.js').Files} Files */

/**
 * Own a file map and a reviewable change. Like useState, initialFiles is read
 * on mount. Call setFiles for manual edits or to replace a loaded project.
 * @param {Files} initialFiles
 * @param {import('./change-session.js').ChangeOptions} [options]
 */
export function usePatchling(initialFiles, options = {}) {
  const [session] = useState(() => createChangeSession(initialFiles));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  // An account or provider switch retires any in-flight work and review.
  useEffect(() => session.discard, [session, options.apiKey, options.baseUrl,
    options.apply?.apiKey, options.apply?.baseUrl]);
  return {
    ...state,
    /** @param {string} goal */
    generate: goal => session.generate(goal, options),
    setFiles: session.setFiles,
    discard: session.discard,
    apply: session.apply,
    undo: session.undo,
  };
}
