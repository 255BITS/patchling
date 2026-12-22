/** Aider's path-labelled whole-file and SEARCH/REPLACE formats. */
import { PatchError, lineFraming, startsPatch, trim, trimEnd } from './patch-syntax.js';
import { splitLinesKeepEnds } from './text.js';

export const SEARCH = '<<<<<<< SEARCH';
const DIVIDER = '=======';
const REPLACE = '>>>>>>> REPLACE';
const MARKERS = new Set([SEARCH, DIVIDER, REPLACE]);
const eol = /(?:\r\n|\r|\n)$/;
const withoutEol = (line) => line.replace(eol, '');
const trailingSpace = /[ \t]+$/;
const unifiedStart = /^(?:diff --git |a\/[^ \t\v\f]+[ \t\v\f]+b\/|---?[ \t\v\f]|@@|\*\*\* Begin Patch$)/;

// A filename occupies its own line. Backticks allow spaces in paths.
function filename(label) {
  const quoted = /^`([^`\x00-\x1f]+)`$/.exec(label);
  if (quoted) return quoted[1];
  return /^[\p{L}\p{N}_./@+\-]+$/u.test(label) ? label : null;
}

/** @typedef {{path: string | null, search: string[] | null, replacement: string, patch: string}} EditBlock */

/**
 * Return null for other diff formats, [] for incomplete edit syntax.
 * Each entry carries a self-contained patch for the existing [path, patch] API.
 * @returns {EditBlock[] | null}
 * @param {string} text
 * @param {boolean} [singleFile] allow bare SEARCH blocks in a single-file applier
 * @param {{text: string, framing: string | null}[]} [patches] collects unified patches. Anchored callers pass it, and then
 *   nothing with an unclear target is ignored and different edit formats cannot be mixed.
 */
export function readEditBlocks(text, singleFile = false, patches = undefined) {
  if (!text.includes(SEARCH) && !text.includes('```') && !text.includes('~~~')) return null;
  const source = splitLinesKeepEnds(text);
  const lines = source.map(withoutEol);
  const edits = [];
  const raw = (start, end) => source.slice(start, end).join('');

  function readSearch(path, start, limit) {
    let pos = start + 1;
    while (pos < limit && !MARKERS.has(lines[pos])) pos++;
    if (lines[pos] !== DIVIDER || pos >= limit) return -1;
    const divider = pos++;
    while (pos < limit && !MARKERS.has(lines[pos])) pos++;
    if (lines[pos] !== REPLACE || pos >= limit) return -1;
    edits.push({ path, search: lines.slice(start + 1, divider), replacement: raw(divider + 1, pos),
      patch: (path === null ? '' : quotePath(path) + '\n') + raw(start, pos + 1) });
    return pos + 1;
  }

  // The last nonblank line decides whether a block continues the previous file.
  let previous = '';
  let unlabelled = false;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    // A unified hunk (including Markdown source) belongs to the legacy parser.
    if (patches && (startsPatch(lines, i) || line.startsWith('@@'))) {
      if (edits.length || patches.length || followedByEdit(lines, i + 1)) return [];
      patches.push({ text: raw(i, lines.length), framing: lineFraming(text) });
      return null;
    }
    if (!patches && unifiedStart.test(line)) return edits.length ? [] : null;
    const label = filename(lines[i - 1] ?? '');
    const inherited = previous === REPLACE ? edits[edits.length - 1]?.path : null;
    if (line === SEARCH) {
      const path = inherited ?? label;
      if ((!path && !singleFile) || patches?.length) return [];
      i = readSearch(path, i, lines.length);
      if (i < 0) return [];
      previous = REPLACE;
      continue;
    }
    if (MARKERS.has(line)) return [];
    const fence = /^(`{3,}|~{3,})([^`~]*)$/.exec(line);
    if (!fence) {
      if (trim(line)) previous = line;
      i++;
      continue;
    }
    const info = trim(fence[2]);
    const close = fence[1];
    let end = i + 1;
    while (end < lines.length && trimEnd(lines[end]) !== close) end++;
    let body = i + 1;
    while (body < end && !trim(lines[body])) body++;
    if (patches) {
      const quoted = label && lines[i - 1].startsWith('`');
      const named = /^(?:diff|patch)$/.test(info) && !quoted;
      const inner = lines.slice(i + 1, end);
      if ((named || (!info && !label)) && inner.some((row, j) => startsPatch(inner, j) || (named && row.startsWith('@@')))) {
        if (edits.length) return [];
        const patch = raw(i + 1, end);
        patches.push({ text: patch, framing: lineFraming(patch) });
        previous = line;
        i = end + 1;
        continue;
      }
      if (patches.length || (named && label)) return [];
    }
    // A single word or filename above a fenced diff is often introductory
    // text. Writing the entire patch into that file would discard its source.
    // An explicitly backtick-quoted path still denotes a whole patch file.
    if (!patches && close === '```' && info === 'diff' && !lines[i - 1]?.startsWith('`')
        && unifiedStart.test(lines[body])) {
      return edits.length ? [] : null;
    }
    let path = label;
    // Some agents put the path after the language, or use a path as the info string.
    const infoPath = info.match(/^[^ \t\v\f]+[ \t\v\f]+([^\n]+)$/)?.[1] ?? (/[./]/.test(info) ? info : '');
    if (infoPath) {
      const inHeader = filename(infoPath);
      if ((inHeader || patches) && path && path !== inHeader) return [];
      path = inHeader;
    }
    if (!path && lines[body + 1] === SEARCH) {
      path = filename(lines[body]);
      if (path) body++;
    }
    // An inherited name continues SEARCH blocks. It never names a whole file.
    if (!path && lines[body] === SEARCH) path = inherited;
    if (path || lines[body] === SEARCH) {
      if (end === lines.length || (!path && !singleFile)) return [];
      if (lines[body] === SEARCH) {
        while (body < end) {
          if (!trim(lines[body])) { body++; continue; }
          if (lines[body] !== SEARCH) return [];
          body = readSearch(path, body, end);
          if (body < 0) return [];
        }
      } else {
        edits.push({ path, search: null, replacement: raw(i + 1, end),
          patch: quotePath(path) + '\n' + raw(i, end + 1) });
      }
    } else if (patches && edits.length) return [];
    // An example without a target is harmless, but a SEARCH block in it is a lost edit.
    else unlabelled ||= lines.slice(body, end).includes(SEARCH);
    previous = line;
    i = end + 1;
  }
  if (unlabelled) return [];
  return edits.length || (patches && !patches.length) ? edits : null;
}

// Text after a raw patch must not hold a fenced patch or SEARCH block, which would be lost.
function followedByEdit(lines, start) {
  const fence = lines.findIndex((line, i) => i >= start && /^(?:`{3,}|~{3,})[^`~]*$/.test(line));
  return lines.includes(SEARCH, start) || (fence >= 0 && lines.some((_, i) => i > fence && startsPatch(lines, i)));
}

/** @param {string} patch Grouped patch emitted by readEditBlocks. */
export function isParsedEditBlock(patch) {
  return /^`[^`\r\n]+`\n(?:<<<<<<< SEARCH(?:\r|\n)|`{3,}|~{3,})/.test(patch);
}

function quotePath(path) {
  return '`' + path + '`';
}

// Use exact lines first. With indentation drift, require one uniform prefix
// across every nonblank line. Internal spaces (including string literals)
// remain significant. Two candidate sites at the same tier are ambiguous (false).
function locate(lines, search, replacement) {
  function unique(matches) {
    let found = null;
    for (let i = 0; i + search.length <= lines.length; i++) {
      const prefix = matches(i);
      if (prefix === null) continue;
      if (found) return false;
      found = { start: i, prefix };
    }
    return found;
  }
  const exact = unique(i => search.every((s, j) => s === lines[i + j]) ? '' : null);
  if (exact === false) return false;
  if (exact) return { start: exact.start, replacement };
  const anchor = search.findIndex(s => s.replace(trailingSpace, '') !== '');
  if (anchor < 0) return null;
  const nonblank = [...search, ...replacement].filter(s => s.replace(trailingSpace, '') !== '');
  let base = nonblank[0].match(/^[ \t]*/)[0];
  for (const s of nonblank) {
    while (!s.startsWith(base)) base = base.slice(0, -1);
  }
  const relative = search.map(s => s.slice(base.length).replace(trailingSpace, ''));
  const match = unique(i => {
    const target = lines[i + anchor].replace(trailingSpace, '');
    if (!target.endsWith(relative[anchor])) return null;
    const prefix = target.slice(0, target.length - relative[anchor].length);
    if (!/^[ \t]*$/.test(prefix)) return null;
    return relative.every((s, j) => lines[i + j].replace(trailingSpace, '') === (s ? prefix + s : '')) ? prefix : null;
  });
  return match && {
    start: match.start,
    replacement: replacement.map(s => s.replace(trailingSpace, '') ? match.prefix + s.slice(base.length) : s),
  };
}

/**
 * Apply all blocks for one file in order, or throw without partial edits.
 * @param {string} original
 * @param {EditBlock[]} edits
 * @returns {string}
 */
export function applyEditBlocks(original, edits) {
  if (!edits.length || edits.some(e => e.path !== edits[0].path)) throw new PatchError('Expected edit blocks for one file');
  let content = original;
  for (const { search, replacement } of edits) {
    if (search === null || !search.length) {
      // An empty SEARCH denotes creation. Refuse to overwrite or append to a populated file.
      if (search !== null && content) {
        throw new PatchError('Empty SEARCH conflicts with a populated file', { code: 'already_exists' });
      }
      content = replacement;
      continue;
    }
    const source = splitLinesKeepEnds(content);
    const match = locate(source.map(withoutEol), search, splitLinesKeepEnds(replacement).map(withoutEol));
    if (!match) {
      throw new PatchError('SEARCH did not identify a unique target', { code: match === false ? 'ambiguous' : 'no_match' });
    }
    const end = match.start + search.length;
    const ending = source[match.start].match(eol)?.[0] ?? content.match(/\r\n|[\r\n]/)?.[0] ?? '\n';
    const terminated = eol.test(source[end - 1]);
    const body = match.replacement.map((s, i, all) => s + (i < all.length - 1 || terminated ? ending : '')).join('');
    content = source.slice(0, match.start).join('') + body + source.slice(end).join('');
  }
  return content;
}
