/**
 * Diff parsing and in-memory diff application, ported from gptdiff's
 * applydiff.py. The browser has no filesystem, so `applyDiff` operates on a
 * plain `{ path: content }` map instead of a project directory on disk.
 */

import { SEARCH, applyEditBlocks, isParsedEditBlock, readEditBlocks } from './editblocks.js';
import { extractDiffBlocks, splitLines } from './text.js';
import { anchorHunks, changedRows, narrowSites } from './anchored.js';
import { LineIndex, blockSites, indexedSites, worthIndexing } from './line-index.js';
import {
  PatchError, checkArguments, escapesRoot, headerPair, lineFraming, safeMapPath, safePath, startsFile, trim, trimEnd,
  trimStart,
} from './patch-syntax.js';

const hasOwn = (map, key) => Object.prototype.hasOwnProperty.call(map, key);

// Git frames patches with LF. Indexed Git hunks write literal line endings
// even for LF-only insertions into a CRLF file. Uniformly CRLF- or CR-framed
// patches and LF-only model edits still use logical lines. With mixed framing
// a CR in a body row is file data.
const INDEX_LINE = /^index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]+)?$/;
function hasLiteralCR(patch) {
  const framing = lineFraming(patch);
  return framing === null || (framing === '\n' && hasGitIndex(patch));
}

// Only the preamble can hold the index line. Added text may look like one.
function hasGitIndex(patch) {
  const lines = patch.split(patch.includes('\n') ? /\r?\n/ : '\r');
  const start = lines.findIndex(line => line.startsWith('@@'));
  return lines.slice(0, start < 0 ? undefined : start).some(line => INDEX_LINE.test(line));
}

function contentLines(text, literalCR) {
  if (!literalCR) return splitLines(text);
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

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
export function parseDiffPerFile(diffText) {
  const groups = parsePatchGroups(diffText);
  // This list has no way to report one bad path, so edit blocks stay all or nothing.
  if (groups.some(([path, [patch]]) => isParsedEditBlock(patch) && escapesRoot(path))) return [];
  return groups.map(([path, sections]) => {
    if (sections.length === 1) return [path, sections[0]];
    const eol = lineFraming(sections[0]) ?? '\n';
    // Update File envelopes carry the target outside each hunk body. Keep a
    // boundary in the public joined string so it can also be replayed directly.
    const joined = sections.map(patch => /^(?:diff --git |a\/|---?\s)/.test(patch)
      ? patch : `--- a/${path}\n+++ b/${path}\n${patch}`).join(eol);
    return [path, joined];
  });
}

/** @param {Array<[string,string]>} diffs @returns {Array<[string,string[]]>} */
function groupSections(diffs) {
  const groups = new Map();
  for (const [path, patch] of diffs) {
    if (!groups.has(path)) groups.set(path, []);
    groups.get(path).push(patch);
  }
  return Array.from(groups);
}

// Git quotes path bytes with C escapes. Consecutive octal escapes form one
// UTF-8 sequence. A replacement character could select a different file.
function decodePath(label) {
  if (!label || label.includes('\0')) throw new PatchError('Invalid Git path');
  if (!label.startsWith('"')) return label;
  if (!/^"(?:[^"\\]|\\(?:[abtnvfr"\\]|[0-3][0-7]{2}))*"$/.test(label)) {
    throw new PatchError('Invalid quoted Git path');
  }
  const escapes = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  const path = label.slice(1, -1).replace(/(?:\\[0-3][0-7]{2})+|\\./g, escape => {
    if (escape.length === 2) return escapes[escape[1]];
    const bytes = Uint8Array.from(escape.slice(1).split('\\'), value => parseInt(value, 8));
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new PatchError('Invalid UTF-8 in quoted Git path');
    }
  });
  if (!path || path.includes('\0')) throw new PatchError('Invalid quoted Git path');
  return path;
}

// Git's diff.mnemonicPrefix names the two sides according to what is
// compared (e.g. index vs. worktree). Only strip those prefixes as a pair.
const gitPrefixes = new Set(['ab', 'ba', 'iw', 'wi', 'ci', 'ic', 'cw', 'wc', '12', '21']);

function gitHeader(line) {
  const git = line.startsWith('diff --git ');
  if (!git && !(line.startsWith('a/') && line.includes(' b/'))) return null;
  const names = git ? line.slice('diff --git '.length) : line;
  // Git leaves spaces unquoted. The separator for a same-path edit is in
  // the middle, even if the path contains another literal " b/".
  const mid = (names.length - 1) / 2;
  const pair = names[mid] === ' ' ? [names.slice(0, mid), names.slice(mid + 1)] : trim(names).split(/[ \t\v\f]+/);
  if (pair.length !== 2) throw new PatchError('Ambiguous Git paths or unsupported rename');
  const [from, to] = pair.map(decodePath);
  if (from[1] === '/' && to[1] === '/' && gitPrefixes.has(from[0] + to[0])
      && from.length > 2 && from.slice(2) === to.slice(2)) {
    return { path: to.slice(2), from, to };
  }
  if (from && from === to) return { path: from, from, to }; // git diff --no-prefix
  throw new PatchError('Mismatched Git paths or unsupported rename');
}

function unifiedTarget(from, to, git, /** @type {ParseOptions} */ { anchored, lookup, ambiguous }) {
  function nameOf(match) {
    const raw = git || match[2] ? match[1] : trimEnd(match[1]);
    const name = decodePath(raw);
    if (name === '/dev/null' && raw !== name) throw new PatchError('Unexpected quoted /dev/null');
    return name;
  }
  const source = nameOf(from), dest = nameOf(to);
  const target = dest === '/dev/null' ? source : dest;
  if (!target || target === '/dev/null') throw new PatchError('Missing file path in unified diff');
  const stripPrefix = name => name.replace(/^[ab]\//, '');
  if (git) {
    const matches = (name, expected) => name === '/dev/null' || name === expected || stripPrefix(name) === git.path
      || name === git.path;
    if (!matches(source, git.from) || !matches(dest, git.to)) {
      throw new PatchError('Conflicting Git and unified diff paths');
    }
    return git.path;
  }
  if (source[1] === '/' && dest[1] === '/' && gitPrefixes.has(source[0] + dest[0])
      && source.length > 2 && source.slice(2) === dest.slice(2)) return dest.slice(2);
  if (source !== '/dev/null' && dest !== '/dev/null'
      && (anchored || (/^[ab]\//.test(source) && /^[ab]\//.test(dest)))
      && stripPrefix(source) !== stripPrefix(dest)) {
    throw new PatchError('Conflicting paths in file headers');
  }
  if (!stripPrefix(target)) throw new PatchError('Missing file path in unified diff');
  // Identical names can mean a real directory called a or b. Only the files can tell.
  if (lookup && source === dest && stripPrefix(target) !== target && lookup(target) !== undefined) {
    if (lookup(stripPrefix(target)) === undefined) return target;
    ambiguous?.add(stripPrefix(target));
  }
  return stripPrefix(target);
}

// Models often invent the hashes. Only INDEX_LINE makes a section literal.
const METADATA = /^(?:(?:old|new|new file|deleted file) mode [0-7]+|(?:(?:dis)?similarity )?index [^\n]*)$/;
const METADATA_NAME = /^(?:(?:old|new|new file|deleted file) mode|(?:(?:dis)?similarity )?index) /;
const SPECIAL_MODE = /^(?:(?:old|new|new file|deleted file) mode|index [^ ]+) (?:120000|160000)[ \t]*$/;
// A Git section names its operation in the metadata, and again in the header pair.
const modeOperation = line => ({ 'new file mode ': 'create', 'deleted file mode ': 'delete' })[line.match(/^(?:new|deleted) file mode (?=[0-7]+$)/)?.[0]];

// Translate envelope operations into the same sections as unified diffs.
// Parse the entire input before applying anything, so a malformed directive
// cannot leave a previous operation (particularly Delete File) in effect.
function parseEnvelopes(lines, anchored) {
  /** @type {Array<[string, string]>} */
  const diffs = [];
  let inside = false, operation = null, path = null, body = [];
  function dropBlankTail() {
    while (body.at(-1) === '') body.pop();
  }
  function finish() {
    dropBlankTail();
    if (operation === 'Add') {
      if (body.some(line => !line.startsWith('+'))) throw new PatchError('Expected + lines in Add File');
      const header = `--- /dev/null\n+++ b/${path}`;
      // In an Add File envelope each + is a required marker. Carry that
      // information through the public patch string for literal + lines.
      const label = body.some(doubledPlus) ? ' *** Add File' : '';
      const hunk = body.length ? `\n@@ -0,0 +1,${body.length} @@${label}\n${body.join('\n')}` : '';
      diffs.push([path, header + hunk]);
    } else if (operation === 'Delete') {
      if (body.length) throw new PatchError('Unexpected Delete File contents');
      diffs.push([path, `--- a/${path}\n+++ /dev/null`]);
    } else if (operation === 'Update') {
      if (!body.some(line => /^[-+]/.test(line))) throw new PatchError('Empty Update File');
      const first = skipBlank(body, 0);
      if (body[first].startsWith('@@')) body.splice(0, first);
      if (!body[0].startsWith('@@')) body.unshift('@@');
      const section = [];
      for (let i = 0; i < body.length;) {
        const hunk = readCountedHunk(body, i);
        section.push(...(hunk?.rows ?? [body[i]]));
        i = hunk?.end ?? i + 1;
      }
      diffs.push([path, section.join('\n')]);
    }
    operation = path = null;
    body = [];
  }
  for (const [i, line] of lines.entries()) {
    const marker = trimEnd(line);
    if (line === SEARCH || (!inside && (startsFile(lines, i) || line.startsWith('@@')))) {
      throw new PatchError('Mixed envelope and other edits');
    }
    if (marker === '*** Begin Patch') {
      if (inside) throw new PatchError('Nested Begin Patch');
      inside = true;
    } else if (inside) {
      const directive = /^\*\*\* (Add|Delete|Update) File:([^\n]*)$/.exec(marker);
      if (marker === '*** End Patch') {
        finish();
        inside = false;
      } else if (directive) {
        finish();
        operation = directive[1];
        path = trim(directive[2]);
        if (!path || /[\t\0]/.test(path)) throw new PatchError('Invalid file path in patch envelope');
      } else if (marker === END_OF_FILE && operation === 'Update') {
        if (anchored) dropBlankTail();
        body.push(END_OF_FILE);
      } else if (!operation && !marker) {
        continue;
      } else if (!operation || marker.startsWith('***')) {
        throw new PatchError('Unexpected patch directive');
      } else {
        if (anchored && line.startsWith('@@')) dropBlankTail();
        // Envelope hunk labels may name a function instead of line numbers.
        // Write them as a Git section label, which survives a replay.
        body.push(!line.startsWith('@@') ? line
          : HUNK_HEADER_RE.test(line) || marker === '@@' ? marker : '@@ @@ ' + trim(line.slice(2)));
      }
    }
  }
  if (inside) throw new PatchError('Missing End Patch');
  return diffs;
}

const isPatchHeader = (lines, i) => /^(?:diff --git |\*\*\* Begin Patch[ \t\r\v\f]*$)/.test(lines[i])
  || (lines[i].startsWith('--- ') && !!lines[i + 1]?.startsWith('+++ '));

// A Markdown file can contain a diff fence as hunk context. Unwrap only
// when no patch header precedes the first fence. An unindented ```diff fence is
// no hunk row, so it still overrides a raw sketch above it.
function unwrapFences(diffText) {
  if (!diffText.includes('```') || /^(?:diff --git |a\/|---?\s|@@|\*\*\* Begin Patch)/.test(trimStart(diffText))) return diffText;
  const lines = splitLines(diffText);
  const header = lines.findIndex((_, i) => isPatchHeader(lines, i));
  const fence = lines.findIndex(line => trimStart(line).startsWith('```'));
  if (header >= 0 && header < fence && !/^```[ \t]*diff\b/.test(lines[fence])) return diffText;
  const { text, rest } = labelPatchFences(diffText);
  const blocks = extractDiffBlocks(text);
  const body = blocks.join('\n');
  const rows = splitLines(body);
  const hasPatch = rows.some((line, i) => line.startsWith('@@') || isPatchHeader(rows, i));
  if (!blocks.length || !(hasPatch || header < 0)) return diffText;
  const outside = rest.findIndex((line, i) => line === SEARCH || isPatchHeader(rest, i));
  if (outside >= 0 && (/^(?:<|\*)/.test(rest[outside]) || rest.some((line, i) => i > outside && line.startsWith('@@')))) {
    throw new PatchError('Edits outside the diff fences');
  }
  return body;
}

// Models also wrap a patch in a bare or ```patch fence. Label these like ```diff
// fences. `rest` holds the lines below the first of them which belong to none.
function labelPatchFences(diffText) {
  const lines = diffText.split('\n');
  const rest = [];
  let indent = null, found = false, other = false;
  for (const [i, line] of lines.entries()) {
    const fence = trim(line);
    if (indent !== null) {
      if (['```', indent + '```'].includes(trimEnd(line))) indent = null;
      continue;
    }
    if (/^```[ \t]*diff$/.test(fence) || (!other && /^```[ \t]*(?:patch)?$/.test(fence) && patchBelow(lines, i + 1))) {
      indent = line.slice(0, line.indexOf('```'));
      lines[i] = indent + '```diff';
      found = true;
      other = false;
      continue;
    }
    if (fence.startsWith('```')) other = !other || fence !== '```';
    if (found) rest.push(trimEnd(line));
  }
  return { text: lines.join('\n'), rest };
}

function patchBelow(lines, i) {
  while (i < lines.length && !trim(lines[i])) i++;
  return i < lines.length && isPatchHeader(lines, i);
}

// GNU diff -N marks an absent file with the Unix epoch instead of /dev/null.
function isEpoch(header) {
  const stamp = /\t([0-9]{4}-[0-9]{2}-[0-9]{2}) ((?:[01][0-9]|2[0-3]):[0-9]{2}:[0-9]{2})(?:\.0+)? ([-+][0-9]{2})([0-9]{2})[ \t]*$/.exec(header);
  return !!stamp && Date.parse(`${stamp[1]}T${stamp[2]}${stamp[3]}:${stamp[4]}`) === 0;
}

/**
 * `lookup` returns a file's current text. It settles headers which could also be
 * content, or name a real a/ or b/ directory. `ambiguous` collects unsettled paths.
 * @typedef {{anchored?: boolean, lookup?: (path: string | null) => string | undefined, ambiguous?: Set<string>}} ParseOptions
 * @param {string} diffText
 * @param {ParseOptions} [options]
 * @returns {Array<[string,string[]]>}
 * @throws {PatchError} Anchored callers never get an empty list for a refused reply.
 */
export function parsePatchGroups(diffText, options = {}) {
  const { anchored = false, lookup } = options;
  if (anchored && diffText.includes('\0')) throw new PatchError('Invalid patch');
  if (diffText.startsWith('\ufeff')) diffText = diffText.slice(1);
  /** @type {{text: string, framing: string | null}[] | undefined} */
  const patches = anchored ? [] : undefined;
  const edits = readEditBlocks(diffText, false, patches);
  if (anchored && edits?.length === 0) throw new PatchError('Incomplete, unlabelled or mixed edit formats');
  if (edits !== null) {
    // The edit-block protocol already replays all blocks for one path atomically.
    return groupSections(edits.map(({path, patch}) => [path, patch]))
      .map(([path, blocks]) => [path, [blocks.join('\n')]]);
  }

  if (!patches) return groupSections(parseSections(unwrapFences(diffText), lineFraming(diffText), options));
  if (!patches.length) patches.push({ text: diffText, framing: lineFraming(diffText) });
  return groupSections(patches.flatMap(({ text, framing }) => parseSections(text, framing, options)));
}

/** @returns {Array<[string, string]>} */
function parseSections(diffText, framing, /** @type {ParseOptions} */ options) {
  const { anchored = false, lookup } = options;
  const lines = contentLines(diffText, framing === null);
  if (lines.some(line => trimEnd(line) === '*** Begin Patch')) return parseEnvelopes(lines, anchored);
  // An index line selects literal LF rows. Keep the original framing beside it.
  const eol = framing && lines.some(line => INDEX_LINE.test(line)) ? framing : '\n';
  const headerRow = i => framing === null ? (lines[i] ?? '').replace(/\r$/, '') : lines[i] ?? '';
  /** @type {Array<[string, string]>} */
  const diffs = [];
  let path = null;
  let section = [];

  let implicitDeletion = false;
  let gitPreamble = null;
  let operation = null;
  let unplacedRows = false;
  let indexed = false;
  let hunks = 0;
  let inHunk = false;

  // Blank lines often separate hunks and files. They are no evidence of a blank row.
  function dropBlankTail() {
    if (anchored) while (section.at(-1) === '') section.pop();
  }

  function finish() {
    if (path !== null) {
      if (implicitDeletion && section[1] !== '+++ /dev/null') {
        section.splice(1, 0, '+++ /dev/null');
      }
      dropBlankTail();
      diffs.push([path, section.join(eol)]);
    }
    section = [];
    path = null;
    implicitDeletion = indexed = inHunk = unplacedRows = false;
    operation = null;
    hunks = 0;
  }

  // `new file mode` may repeat the path on both sides. Other operations must agree.
  function checkOperationName() {
    const kind = sectionKind(section.filter(line => !METADATA.test(line)).join('\n'));
    if (anchored && operation && operation !== kind && !(operation === 'create' && kind === 'edit')) {
      throw new PatchError('Git metadata disagrees with the file headers', { path });
    }
  }

  // Git counts are exact, so an index line makes every counted row literal.
  // Otherwise a header pair ends an overcounted hunk unless the file holds that row.
  const targetLines = new Map();
  const beforeHunk = i => lines[skipBlank(lines, i)]?.startsWith('@@');
  function startsNextFile(i) {
    if (indexed || !isPathPair(headerRow(i), headerRow(i + 1))) return false;
    if (!beforeHunk(i + 2) && (skipBlank(lines, i + 2) < lines.length || !DELETE_HEADER.test(headerRow(i + 1)))) return false;
    if (!targetLines.has(path)) targetLines.set(path, new Set(splitLines(lookup?.(path) ?? '')));
    return !targetLines.get(path).has(headerRow(i).slice(1));
  }

  for (let i = 0; i < lines.length; i++) {
    // A model may drop only the old header marker. Require both path
    // prefixes and a following hunk, then run the usual conflict checks.
    const line = headerRow(i);
    const pair = headerPair(lines, i);
    const git = pair ? null : gitHeader(line);
    if (git !== null) {
      finish();
      path = git.path;
      gitPreamble = git;
    } else if (line.startsWith('@@')) {
      if (path === null && anchored) throw new PatchError('Hunk without a file header');
      if (unplacedRows) throw new PatchError('Patch rows without a hunk header', { path });
      dropBlankTail();
      gitPreamble = null;
      inHunk = true;
      hunks++;
      // Within a counted hunk even paired ---/+++ lines can be payload.
      const hunk = readCountedHunk(lines, i, startsNextFile);
      if (hunk) {
        section.push(line, ...hunk.rows.slice(1));
        i = hunk.end - 1;
        inHunk = false;
        continue;
      }
    } else {
      if (line === SEARCH) throw new PatchError('Mixed edit formats', { path });
      if (path !== null && !hunks) {
        if (anchored && isHunk(line)) throw new PatchError('Indented hunk header', { path });
        if (/^(?:(?:rename|copy) (?:from|to) |GIT binary patch|Binary files )/.test(line)) {
          throw new PatchError('Unsupported Git rename, copy or binary patch', { path });
        }
        if (SPECIAL_MODE.test(line)) {
          throw new PatchError('Unsupported symbolic link or submodule', { path });
        }
        if (isSignature(lines, i)) {
          i = nextBoundary(lines, i, '@@') - 1;
          gitPreamble = null;
          continue;
        }
        indexed ||= INDEX_LINE.test(line.replace(/\r$/, ''));
        const named = modeOperation(line);
        if (anchored && named && operation && named !== operation) throw new PatchError('Conflicting Git modes', { path });
        operation = named || operation;
        if (named && !gitPreamble) checkOperationName();
      }
      if (gitPreamble && /^deleted file mode [0-7]+$/.test(line)) implicitDeletion = true;
      // LLMs also emit bare @@ or inaccurate counts. In that case a new
      // header pair is recognizable by the hunk which follows it.
      if (pair && (!inHunk || beforeHunk(i + 2) || startsNextFile(i) || (anchored && section.at(-1) === ''))) {
        if (!gitPreamble) finish();
        path = unifiedTarget(...pair, gitPreamble, options);
        implicitDeletion = false;
        const ranges = lines[skipBlank(lines, i + 2)]?.match(HUNK_HEADER_RE) ?? [];
        const absent = (header, start) => ranges[start] === '0' && ranges[start + 1] === '0' && isEpoch(header);
        const [old, next] = pair.map(match => match.input);
        section.push(absent(old, 1) ? '--- /dev/null' : old, absent(next, 3) ? '+++ /dev/null' : next);
        checkOperationName();
        i++;
        gitPreamble = null;
        inHunk = false;
        continue;
      }
      if (anchored && path !== null && !hunks && /^[-+\\]/.test(line)) {
        // A deletion without a hunk has to account for its rows itself.
        if (gitPreamble || sectionKind(section.join('\n')) !== 'delete') throw new PatchError('Patch rows without a hunk header', { path });
        unplacedRows = true;
      }
    }
    // A CR belongs to a header, but is data in a row.
    section.push(line.startsWith('@@') || (!hunks && !/^[-+]/.test(line)) ? line : lines[i]);
  }
  finish();
  return diffs;
}

const END_OF_FILE = '*** End of File';
const HUNK_HEADER_RE = /^@@(?: -(\d+)(?:,(\d+))?)?(?: \+(\d+)(?:,(\d+))?)? @@/;

function skipBlank(lines, i) {
  while (lines[i] === '') i++;
  return i;
}

const isSignature = (lines, i) => /^-- \r?$/.test(lines[i]) && /^[0-9]+\.[0-9]+/.test(lines[i + 1] ?? '');

// The next line which cannot belong to text after a hunk.
function nextBoundary(lines, i, directive = '*** ') {
  while (i < lines.length && lines[i] !== SEARCH && !lines[i].startsWith('@@') && !lines[i].startsWith(directive)
      && !startsFile(lines, i)) i++;
  return i;
}

// A complete counted hunk can be followed by a mail signature, separators or
// prose. Keep any region with +/- rows: a model may have undercounted the hunk.
function skipTrailer(lines, i) {
  if (isSignature(lines, i)) return nextBoundary(lines, i, '@@');
  if (i >= lines.length || /^(?:[-+ \\]|@@)/.test(lines[i])) return i;
  const end = nextBoundary(lines, i);
  return lines.slice(i, end).some(line => /^(?:[-+\\]|GIT binary patch|Binary files )/.test(line)) ? i : end;
}

// `--- a/X` above `+++ b/X`, or /dev/null on exactly one side.
function isPathPair(from, to) {
  if (!from.startsWith('--- ') || !to.startsWith('+++ ')) return false;
  let [old, next] = [from, to].map(line => trimEnd(line.slice(4).split('\t')[0]));
  if (old === '/dev/null' || next === '/dev/null') return old !== next;
  if (old.startsWith('"') && next.startsWith('"')) [old, next] = [old.slice(1), next.slice(1)];
  return old.startsWith('a/') && next.startsWith('b/') && old.length > 2 && old.slice(2) === next.slice(2);
}

const doubledPlus = line => line.startsWith('++') && !line.startsWith('+++');

// A `++`-prefixed row may be a malformed double-plus addition (LLM emitted
// `++foo` meaning "add foo") or a legitimate addition of a line whose content
// itself starts with `+`. Applying either reading risks silent corruption
// under the other. Exact counts beside an ordinary addition settle it. The
// caller may instead trust exact counts alone.
function literalPlus(header, rows, trustCounts = false) {
  if (header?.[1] === undefined || header[3] === undefined) return false;
  const count = marker => rows.filter(row => row[0] !== marker && row[0] !== '\\').length;
  return count('+') === Number(header[2] ?? 1) && count('-') === Number(header[4] ?? 1)
    && (trustCounts || rows.some(row => row.startsWith('+') && !doubledPlus(row)));
}

// Read one hunk header. Without line numbers, a label and an End of File row can locate it.
function readHeader(line) {
  const text = trim(line);
  const match = text.match(HUNK_HEADER_RE);
  const bare = match?.[1] === undefined && match?.[3] === undefined;
  return { match, bare, label: bare ? trim(text.slice(match?.[0].length ?? 2)) : '' };
}

// Split off the rows below one header, without the End of File directive.
function readRows(lines, start) {
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('@@')) end++;
  const rows = lines.slice(start + 1, end).filter(line => trimEnd(line) !== END_OF_FILE);
  const marker = lines.slice(start + 1, end).findIndex(line => trimEnd(line) === END_OF_FILE);
  const atEnd = marker >= 0;
  return { rows, end, atEnd, misplacedEnd: atEnd && lines.slice(start + marker + 2, end).some(Boolean) };
}

// With zero old lines, the coordinate names the line *before* the insertion.
function hunkOffset(header) {
  return Math.max(0, Number(header[1] ?? 1) - (header[2] === '0' ? 0 : 1));
}

// Read a counted hunk with its EOF marker. `end` also skips the text below it.
function readCountedHunk(lines, start, startsNextFile = () => false) {
  let end = countedHunkEnd(lines, start, startsNextFile);
  if (end === null) return null;
  if (lines[end]?.startsWith('\\')) end++;
  // Text below a hunk that declares no rows can be the lost rows themselves.
  const empty = end === start + 1 && !isSignature(lines, end);
  return { rows: lines.slice(start, end), end: empty ? end : skipTrailer(lines, end) };
}

// Return the first line after a complete unified hunk. Tolerate inaccurate
// model-generated ranges by letting the outer parser find the next boundary.
function countedHunkEnd(lines, start, startsNextFile) {
  const header = lines[start].match(HUNK_HEADER_RE);
  if (!header || header[1] === undefined || header[3] === undefined) return null;
  let old = Number(header[2] ?? 1), added = Number(header[4] ?? 1);
  let i = start + 1, nonblank = i;
  while (old || added) {
    if (startsNextFile(i)) return i;
    if (nonblank <= i) nonblank = skipBlank(lines, i);
    // An editor may strip the space from an empty context row.
    const blankContext = lines[i] === '' && /^[-+ ]/.test(lines[nonblank] ?? '') && !headerPair(lines, nonblank);
    const prefix = blankContext ? ' ' : lines[i]?.[0];
    i++;
    if (prefix === ' ' || prefix === '-') old--;
    if (prefix === ' ' || prefix === '+') added--;
    if (![' ', '-', '+', '\\'].includes(prefix) || old < 0 || added < 0) return null;
  }
  return i;
}

// Every emitted line has a terminator until the final EOF decision. An empty
// line is one output row, even though its text has length zero.
function sourceEndings(original, literalCR) {
  if (literalCR) return () => '\n';
  const endings = original.match(/\r\n|\r|\n/g) || [];
  return index => endings[index] ?? endings.at(-1) ?? '\n';
}

function joinOutput(rows, unterminated, literalCR) {
  if (unterminated && rows.length) {
    const last = rows.length - 1;
    rows[last] = literalCR ? rows[last].slice(0, -1) : rows[last].replace(/(?:\r\n|[\r\n])$/, '');
  }
  return rows.join('');
}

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
export function applyPatchToFile(originalContent, patch) {
  try {
    return replayPatch(originalContent, patch);
  } catch (error) {
    if (error instanceof PatchError) return null;
    throw error;
  }
}

/**
 * Like applyPatchToFile, but a refusal throws and says why.
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string}
 */
export function replayPatch(originalContent, patch) {
  let content = originalContent;
  for (const section of singleFileSections(patch, originalContent)) {
    const action = checkOperation(content, section);
    if (action === 'delete') content = undefined;
    if (action === 'apply') content = applySinglePatch(content ?? '', section);
  }
  return content ?? '';
}

/**
 * @typedef {{anchored?: boolean, trustCounts?: boolean, additionsCreate?: boolean, plan?: Parameters<typeof anchorHunks>[5]}} ReplayOptions
 *   `trustCounts` reads `++` rows literally in every exactly counted hunk.
 *   `additionsCreate` lets anchored additions without old rows create an absent file.
 */
function parseHunks(patch, literalCR, { anchored = false, trustCounts = false } = {}, operation = 'edit') {
  const patchLines = contentLines(patch, literalCR);
  const indexed = hasGitIndex(patch);

  // Parse the patch into hunks: { hint, ops: [{ kind, text }] } where kind is
  // 'context' | 'del' | 'add'.
  /** @type {import('./anchored.js').Hunk[]} */
  const hunks = [];
  let i = 0;
  while (i < patchLines.length) {
    if (!isHunk(patchLines[i])) {
      i += 1;
      continue;
    }
    const number = hunks.length + 1;
    const invalid = message => new PatchError(message, { reason: 'malformed_hunk', hunk: number });
    // With mixed framing a CR here belongs to the header, not to a row.
    const line = patchLines[i].replace(/\r$/, '');
    const { match, bare, label } = readHeader(line);
    if (!match && trim(line) !== '@@') throw invalid('Invalid hunk header');
    const badRange = i => {
      const start = Number(match[i]), count = Number(match[i + 1] ?? 1);
      return match[i]?.length > 32 || match[i + 1]?.length > 32
        || !Number.isSafeInteger(start) || !Number.isSafeInteger(count) || (!start && count);
    };
    if (anchored && ((trimEnd(line) !== '@@' && !HUNK_HEADER_RE.test(line)) || (!bare && [1, 3].some(badRange)))) {
      throw invalid('Invalid hunk header');
    }
    // A new file has only one insertion point, whatever its header says.
    const hint = !match || operation === 'create' ? 0 : hunkOffset(match);
    const declaredNewCount = match?.[3] === undefined ? null : Number(match[4] ?? 1);
    const { rows, end, atEnd, misplacedEnd } = readRows(patchLines, i);
    i = end;
    if (anchored && misplacedEnd) throw invalid('Rows after End of File');
    if (rows.some(doubledPlus) && !indexed && !line.endsWith('@@ *** Add File')
        && !literalPlus(match, rows, trustCounts)) throw invalid('Ambiguous addition');
    /** @type {Array<{kind: string, text: string, noNewline?: boolean}>} */
    const ops = [];
    let nonblank = 0;
    for (const [row, pline] of rows.entries()) {
      if (pline.startsWith('\\')) {
        if (anchored && (pline !== '\\ No newline at end of file' || !ops.length || ops.at(-1).noNewline)) {
          throw invalid('Invalid EOF marker');
        }
        // "\ No newline at end of file" marker — record it on the op it
        // annotates (the previous body line) so the collapse rule below can
        // recognize git's end-of-file newline-change pattern and the final
        // assembly step knows not to append a trailing newline there.
        if (ops.length) ops[ops.length - 1].noNewline = true;
      } else if (pline.startsWith(' ')) {
        ops.push({ kind: 'context', text: pline.slice(1) });
      } else if (pline.startsWith('-')) {
        ops.push({ kind: 'del', text: pline.slice(1) });
      } else if (pline.startsWith('+')) {
        ops.push({ kind: 'add', text: pline.slice(1) });
      } else {
        if (nonblank <= row) nonblank = skipBlank(rows, row);
        // An editor may strip the space from an empty context row.
        if (anchored && (pline || !/^[-+ ]/.test(rows[nonblank] ?? '') || headerPair(rows, nonblank))) {
          throw invalid('Invalid hunk operation');
        }
        // Bare context line without a leading space (LLM-style).
        ops.push({ kind: 'context', text: pline });
      }
    }

    // Git's "last line loses its trailing newline" pattern is canonically a
    // del/add pair with identical text plus `\ No newline` markers. Sloppy
    // diffs write the old copy as *context* instead, leaving a trailing
    // `+<line>` that duplicates the last context line:
    //     ` const Retries = 3`      <- kept line
    //     `-const Debug = true`     <- \ No newline at end of file
    //     `+const Retries = 3`      <- \ No newline at end of file
    // Applied literally this duplicates "const Retries = 3". When the final
    // op is such a no-newline add restating the last context line across
    // only deletions, and the @@ header's new-line count confirms the
    // collapsed reading (one line fewer than the literal reading), drop the
    // redundant add — it only re-states the kept line's newline status.
    if (!anchored && declaredNewCount !== null && ops.length) {
      const last = ops[ops.length - 1];
      if (last.kind === 'add' && last.noNewline) {
        let ctxIdx = -1;
        for (let j = ops.length - 2; j >= 0; j--) {
          if (ops[j].kind === 'context') {
            ctxIdx = j;
            break;
          }
          if (ops[j].kind !== 'del') break; // only deletions may intervene
        }
        if (ctxIdx !== -1 && ctxIdx < ops.length - 2 && ops[ctxIdx].text === last.text) {
          const literalNewCount = ops.filter((o) => o.kind !== 'del').length;
          if (declaredNewCount === literalNewCount - 1) ops.pop();
        }
      }
    }

    // The rest of a hunk without changes can be lost. With exact counts it is only context.
    if (ops.every(op => op.kind === 'context') && match?.[1] !== undefined && match[3] !== undefined
        && [2, 4].some(i => Number(match[i] ?? 1) !== ops.length)) throw invalid('Truncated hunk');
    if (anchored) {
      const old = ops.filter(o => o.kind !== 'add');
      const next = ops.filter(o => o.kind !== 'del');
      if (ops.every(o => o.kind === 'context')
          || [old, next].some(side => side.slice(0, -1).some(op => op.noNewline))) throw invalid('Invalid hunk');
      if ((indexed || operation !== 'edit')
          && ((match && !bare && Number(match[2] ?? 1) !== old.length)
            || (match && !bare && (indexed || operation !== 'create') && Number(match[4] ?? 1) !== next.length)
            || (operation === 'create' && old.length) || (operation === 'delete' && next.length))) {
        throw invalid('Invalid literal file operation');
      }
    }
    const ranges = anchored && !bare ? [1, 3].map(i => [Number(match[i]), Number(match[i + 1] ?? 1)]) : null;
    hunks.push({ hint, ops, ranges, bare, label, atEnd });
  }
  if (!hunks.length && !UNIFIED_START.test(patch)) throw new PatchError('Patch without hunks');
  return hunks;
}

/**
 * Locate a hunk at or after `cursor` by its exact old rows.
 * @param {import('./anchored.js').Hunk} hunk
 * @param {LineIndex} index
 * @param {number} cursor
 * @param {boolean} indexed whether to build the index for this search
 * @param {boolean} unterminated whether the file lacks a final line break
 */
function locateExact(hunk, index, cursor, indexed, unterminated) {
  const { lines } = index;
  const { hint, ops, bare, atEnd } = hunk;
  const old = ops.filter(op => op.kind !== 'add');
  if (!ops.length) return cursor;
  if (!old.length) {
    // Pure-addition hunk (e.g. new file / append): anchor at the hint.
    if (bare && lines.length) {
      if (atEnd) return lines.length;
      throw new PatchError('Insertion without an anchor');
    }
    if (hint > lines.length + 1) throw new PatchError('Insertion past the end of the file');
    return Math.min(Math.max(hint, cursor), lines.length);
  }
  const marked = ops.some(op => op.noNewline);
  const block = old.map(op => op.text);
  let starts;
  if (bare || marked) {
    starts = [...(bare && indexed ? indexedSites(index, block, cursor) : blockSites(lines, block, cursor))];
  } else {
    // The site nearest to the line number wins. Below that line, look only for a closer one.
    starts = [...blockSites(lines, block, cursor, hint + 1)];
    const end = starts.length ? 2 * hint - starts.at(-1) : Infinity;
    const [below] = blockSites(lines, block, Math.max(cursor, hint + 1), end);
    if (below !== undefined) starts.push(below);
  }
  let sites = starts.map(start => ({ start, end: start + old.length }));
  if (!sites.length) throw new PatchError('No match for a hunk', { code: 'no_match' });
  const copies = sites.length;
  const atLastLine = site => site.end === lines.length;
  // Only the last line of an unterminated file can have an old row with a marker.
  // A marker on an added row also selects the last line, but never against a line number.
  if (marked && sites.some(atLastLine) && (old.some(op => op.noNewline) ? unterminated : bare)) {
    sites = sites.filter(atLastLine);
  }
  if (bare) sites = narrowSites(sites.map(site => ({ ...site, ...changedRows(ops, site) })), hunk, index);
  if (!sites.length) throw new PatchError('The hunk label rules out every match', { code: 'no_match', reason: 'label_mismatch' });
  const site = sites.reduce((best, other) => Math.abs(other.start - hint) < Math.abs(best.start - hint) ? other : best);
  // Any other marker is wrong, or contradicts the line number or the label. It can
  // be ignored where the old rows occur once, but it never chooses between copies.
  if ((bare && sites.length > 1) || (marked && copies > 1 && !atLastLine(site))) {
    throw new PatchError('Ambiguous hunk', { code: 'ambiguous' });
  }
  return site.start;
}

/**
 * @param {string} originalContent
 * @param {string} patch
 * @param {ReplayOptions} [options]
 * @returns {string | null} null only for an anchored hunk without a match
 * @throws {PatchError}
 */
function applySinglePatch(originalContent, patch, options = {}) {
  const { anchored = false, plan } = options;
  const edits = readEditBlocks(patch, true);
  if (edits !== null) return applyEditBlocks(originalContent || '', edits);
  let mark = '';
  if (anchored && originalContent.startsWith('\ufeff') && !/[\r\n][-+ ]\ufeff/.test(patch)) {
    mark = originalContent[0];
    originalContent = originalContent.slice(1);
  }

  // Locate hunks by line text. Reattach each source terminator during replay.
  const literalCR = hasLiteralCR(patch);
  const originalLines = contentLines(originalContent || '', literalCR);
  let hunks = parseHunks(patch, literalCR, options, sectionKind(patch));

  // Track whether the final line pushed to `newLines` should be left without a
  // trailing newline in the reassembled output. This is true either because
  // the patch marks that line with "\ No newline at end of file" and no marked
  // old row contradicts the file, or because the line is carried over verbatim
  // from the original file's own unmodified last line and the original file
  // itself had no trailing newline.
  const originalNoTrailingNewline =
    !!originalContent && !(literalCR ? originalContent.endsWith('\n') : /[\r\n]$/.test(originalContent));
  if (anchored) {
    hunks = anchorHunks(originalContent, originalLines, hunks, originalNoTrailingNewline, literalCR || hasGitIndex(patch), plan);
    if (!hunks) return null;
  }
  let endsWithoutNewline = false;

  const ending = sourceEndings(originalContent || '', literalCR);
  const newLines = [];
  let cursor = 0;
  const index = new LineIndex(originalLines);

  const pushOriginal = (k) => {
    newLines.push(originalLines[k] + ending(k));
    endsWithoutNewline = k === originalLines.length - 1 && originalNoTrailingNewline;
  };

  for (const hunk of hunks) {
    const pos = anchored ? hunk.hint
      : locateExact(hunk, index, cursor, worthIndexing(hunks), originalNoTrailingNewline);
    // A marked old row in a terminated file is a mistake, so a marked new row does
    // not ask to remove the final line break either.
    const dropsNewline = originalNoTrailingNewline || !hunk.ops.some(op => op.kind !== 'add' && op.noNewline);

    // Copy untouched lines between the previous hunk and this one.
    for (let k = cursor; k < pos; k++) pushOriginal(k);

    let idx = pos;
    // A replacement inherits its removed rows’ endings in order. An insertion
    // inherits the preceding row, or the first row at the beginning of a file.
    let removedStart = pos;
    let added = 0;
    for (const op of hunk.ops) {
      if (op.kind === 'add') {
        const source = idx > removedStart ? Math.min(removedStart + added, idx - 1) : Math.max(0, idx - 1);
        newLines.push(op.text + ending(source));
        added++;
        endsWithoutNewline = !!op.noNewline && dropsNewline;
      } else if (op.kind === 'del') {
        if (added) {
          removedStart = idx;
          added = 0;
        }
        idx += 1; // consume the original line without emitting it
      } else {
        pushOriginal(idx); // context: keep the original line
        if (op.noNewline) endsWithoutNewline = dropsNewline;
        idx += 1;
        removedStart = idx;
        added = 0;
      }
    }
    cursor = idx;
  }

  // Append remaining original lines.
  for (let k = cursor; k < originalLines.length; k++) pushOriginal(k);

  return mark + joinOutput(newLines, endsWithoutNewline, literalCR);
}

// parseDiffPerFile exposes one joined string per path. Low-level consumers
// can pass that string back to the single-file APIs without losing boundaries.
function singleFileSections(patch, content = undefined) {
  if (!/^\ufeff?(?:diff --git |---?\s|a\/|\*\*\* Begin Patch)/.test(patch)) return [patch];
  const groups = parsePatchGroups(patch, { lookup: () => content });
  if (groups.length > 1) throw new PatchError('Expected a single-file patch');
  return groups[0]?.[1] ?? [patch];
}

/**
 * Check a per-file patch for deletion without interpreting literal edit-block content.
 * @param {string} patch
 */
export function isDeletionPatch(patch) {
  return sectionKind(singleFileSections(patch).at(-1)) === 'delete';
}

const UNIFIED_START = /^(?:diff --git |a\/|---?[ \t])/;
const isHunk = line => /^[ \t]*@@/.test(line);
const hasHunk = patch => contentLines(patch, hasLiteralCR(patch)).some(isHunk);
const hasRows = (patch, row = /^[-+ ]/) => {
  const lines = splitLines(patch);
  return lines.slice(lines.findIndex(isHunk)).some(line => row.test(line));
};
const DELETE_HEADER = /^\+{2,3}[ \t\v\f]+\/dev\/null(?:\t[^\n]*|[ \r\v\f]*)$/;
const CREATE_HEADER = /^-{2,3}[ \t\v\f]+\/dev\/null(?:\t[^\n]*|[ \r\v\f]*)$/;

function sectionKind(patch) {
  if (isParsedEditBlock(patch) || readEditBlocks(patch, true) !== null) return 'edit';
  let create = false;
  for (const line of contentLines(patch, hasLiteralCR(patch))) {
    if (line.startsWith('@@')) break;
    if (DELETE_HEADER.test(line)) return 'delete';
    if (CREATE_HEADER.test(line) || /^new file mode [0-7]+$/.test(line)) create = true;
  }
  return create ? 'create' : 'edit';
}

// Rows without a hunk header would be ignored, so the edit they describe would be lost.
function checkHunkless(patch, kind, anchored) {
  const git = anchored && patch.startsWith('diff --git ');
  if (kind === 'delete' && !git) return;
  const lines = contentLines(patch, hasLiteralCR(patch));
  const hunk = lines.findIndex(isHunk);
  if (hunk >= 0) lines.length = hunk;
  const pair = lines.findIndex((_, i) => headerPair(lines, i));
  if (pair >= 0) lines.splice(pair, 2);
  const leftover = lines.filter(line => trim(line) && !/^(?:diff --git |a\/.* b\/)/.test(line) && !METADATA.test(line));
  // Without a hunk Git writes only metadata. Any other line can be a lost edit.
  // The parser adds the missing header of a deletion by mode alone.
  if (git && hunk < 0 && leftover.some(line => !METADATA_NAME.test(line) && (pair >= 0 || !DELETE_HEADER.test(line)))) {
    throw new PatchError('Unknown lines in a Git section without hunks');
  }
  if (kind === 'delete') return;
  // Above a hunk, a misspelled header such as "++++ b/x" is no lost row.
  const row = hunk < 0 ? /^[-+\\]/ : /^(?:\+(?!\+)|-(?!-)|\\)/;
  if (kind === 'create' && hunk < 0 ? leftover.length : leftover.some(line => row.test(line))) {
    throw new PatchError('Patch rows without a hunk header');
  }
}

// A new file has no old rows. Text without a + would be lost.
function checkCreation(patch) {
  const lines = contentLines(patch, hasLiteralCR(patch));
  for (let i = lines.findIndex(isHunk); i >= 0 && i < lines.length;) {
    const { rows, end } = readRows(lines, i);
    if (rows.some(trim) && !rows.some(row => row.startsWith('+'))) throw new PatchError('New file without added rows');
    i = end;
  }
}

function matchesDeletion(original, patch, options) {
  const lines = contentLines(patch, hasLiteralCR(patch));
  const start = lines.findIndex(line => line.startsWith('@@'));
  if (start < 0) {
    // A Git deletion without hunks describes an empty file. A standalone
    // /dev/null header is an explicit delete command only without a body.
    if (patch.startsWith('diff --git ') || lines.some(line => /^deleted file mode [0-7]+$/.test(line))) return original === '';
    return lines.slice(lines.findIndex(line => DELETE_HEADER.test(line)) + 1).every(line => !trim(line));
  }
  if (replayOrNull(original, patch, options) !== '') return false;
  if (options.anchored && lines.at(-1).startsWith('\\')
      && (hasLiteralCR(patch) ? /\n$/ : /[\r\n]$/).test(original)) return false;
  // A Git index line signals a literal patch. In contrast to a model edit,
  // reject a stale deletion even if only the file's terminator changed.
  if (!hasGitIndex(patch)) return true;
  const removed = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('@@')) continue;
    if (line.startsWith('-')) removed.push(line.slice(1) + '\n');
    else if (line === '\\ No newline at end of file' && removed.length && i === lines.length - 1) {
      removed[removed.length - 1] = removed.at(-1).slice(0, -1);
    } else return false;
  }
  // A converted patch no longer records which line ending the file had.
  return removed.join('') === (hasLiteralCR(patch) ? original : original.replace(/\r\n?/g, '\n'));
}

function replayOrNull(original, patch, options) {
  try {
    return applySinglePatch(original, patch, { trustCounts: options.trustCounts });
  } catch (error) {
    if (error instanceof PatchError) return null;
    throw error;
  }
}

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
export function checkOperation(original, patch, options = {}) {
  const edits = isParsedEditBlock(patch) ? readEditBlocks(patch, true) : null;
  if (edits) {
    const search = edits[0]?.search;
    if (original === undefined && search?.length) throw new PatchError('Missing file', { code: 'missing_file' });
    if (original && search?.length === 0) {
      throw new PatchError('Creation conflicts with current contents', { code: 'already_exists' });
    }
    return 'apply';
  }
  const kind = sectionKind(patch);
  checkSection(patch, options, kind !== 'create' && original !== undefined && !hasRows(patch, /^[-+]/));
  if (kind === 'delete') {
    if (original === undefined || matchesDeletion(original, patch, options)) return 'delete';
    throw new PatchError('Deletion conflicts with current contents', { code: 'incomplete_deletion' });
  }
  if (kind === 'create') {
    if (!original) return 'apply';
    if (replayOrNull('', patch, options) === original) return 'keep';
    throw new PatchError('Creation conflicts with current contents', { code: 'already_exists' });
  }
  const hunkless = UNIFIED_START.test(patch) && !hasHunk(patch);
  if (original === undefined && (hunkless || !hasRows(patch)
      || (options.anchored && !(options.additionsCreate && !hasRows(patch, /^[- ]/))))) {
    throw new PatchError('Missing file', { code: 'missing_file' });
  }
  if (!hunkless) return 'apply';
  // A bare header pair is a truncated edit. Git writes one only with metadata.
  if (options.anchored && !patch.startsWith('diff --git ')) throw new PatchError('Header without hunks');
  return 'keep';
}

// Judge the section's own syntax, without reading the file.
function checkSection(patch, options, truncated = false) {
  if (isParsedEditBlock(patch)) return;
  const kind = sectionKind(patch);
  checkHunkless(patch, kind, options.anchored);
  if (kind === 'create') checkCreation(patch);
  if (hasHunk(patch) && (options.anchored || truncated)) parseHunks(patch, hasLiteralCR(patch), options, kind);
}

/**
 * @param {string | undefined} original
 * @param {string} patch
 * @returns {'apply' | 'keep' | 'delete' | 'conflict'} checkOperation, with every refusal as 'conflict'
 */
export function fileOperation(original, patch) {
  try {
    return checkOperation(original, patch);
  } catch (error) {
    if (error instanceof PatchError) return 'conflict';
    throw error;
  }
}

/** @param {string} source @param {string} patch @returns {string | null} */
export function anchoredUpdate(source, patch) {
  return sectionKind(patch) === 'edit' ? applySinglePatch(source, patch, { anchored: true }) : null;
}

/**
 * Whether the anchored matcher finds the exact old rows of every hunk with the
 * help of an end-of-file marker. applyPatchToFile refuses such a section if the
 * marker and the line number select different copies.
 * @param {string} source
 * @param {string} patch a section which anchoredUpdate applies
 */
export function selectedByMarker(source, patch) {
  if (!/^\\ No newline at end of file$/m.test(patch)) return false;
  /** @type {import('./anchored.js').HunkDecision[]} */
  const hunks = [];
  applySinglePatch(source, patch, { anchored: true, plan: { path: '', section: 1, blocked: false, hunks } });
  return hunks.every(hunk => hunk.method === 'exact');
}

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
export function applyAnchored(diffText, files) {
  checkArguments('applyAnchored', diffText, files);
  return buildPlan(diffText, files, true).files;
}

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
export function planAnchored(diffText, files) {
  checkArguments('planAnchored', diffText, files);
  return buildPlan(diffText, files, false);
}

/** @param {Record<string, string>} files @returns {(path: string | null) => string | undefined} */
export const fileLookup = files => path => {
  const text = hasOwn(files, path) ? files[path] : undefined;
  if (text !== undefined && typeof text !== 'string') {
    throw new TypeError(`The content of ${JSON.stringify(path)} must be a string`);
  }
  return text;
};

// Name the file and section of any refusal raised by `check`.
function inSection(path, section, check) {
  try {
    return check();
  } catch (error) {
    if (error instanceof PatchError) {
      error.path ??= path;
      error.section ??= section;
    }
    throw error;
  }
}

/** @returns {PatchError} */
function pendingError({ path, section, hunk, reason }) {
  const code = reason === 'ambiguous_match' ? 'ambiguous' : reason === 'malformed_hunk' ? 'invalid_patch' : 'no_match';
  return new PatchError(`${path} section ${section} hunk ${hunk}: ${reason}`, { code, path, reason, section, hunk });
}

/** @returns {AnchoredPlan} With `complete`, throw for the first path which stays pending. */
function buildPlan(diffText, files, complete) {
  const result = new Map(Object.entries(files));
  const staged = new Map();
  /** @type {import('./anchored.js').HunkDecision[]} */
  const hunks = [];
  const ambiguous = new Set();
  const anchored = { anchored: true };
  const lookup = fileLookup(files);
  const groups = parsePatchGroups(diffText, { ...anchored, lookup, ambiguous });
  if (!groups.length && trim(diffText.replace(/^\ufeff/, ''))) throw new PatchError('No edits found');
  // A malformed later section fails the whole patch before any file is read.
  for (const [path, sections] of groups) {
    for (const [index, patch] of sections.entries()) inSection(path, index + 1, () => checkSection(patch, anchored));
  }
  for (const [path, sections] of groups) {
    if (!safePath(path)) throw new PatchError('Unsafe patch path', { code: 'unsafe_path', path });
    if (ambiguous.has(path)) throw new PatchError('Header names two existing files', { code: 'ambiguous', path });
    const initial = lookup(path);
    const first = hunks.length;
    let blocked = false;
    for (const [index, patch] of sections.entries()) {
      inSection(path, index + 1, () => {
        const update = sectionKind(patch) === 'edit';
        if (blocked && !update) return;
        const source = result.get(path);
        const action = checkOperation(source, patch, anchored);
        if (action === 'delete') result.delete(path);
        if (action !== 'apply') return;
        const plan = { path, section: index + 1, blocked, hunks };
        const text = applySinglePatch(source ?? '', patch, { anchored: update, plan });
        if (!blocked) result.set(path, text);
        blocked = hunks.slice(first).some(d => d.reason);
      });
    }
    if (blocked) {
      if (complete) throw pendingError(hunks.slice(first).find(d => d.reason));
      staged.set(path, result.get(path));
      if (initial === undefined) result.delete(path);
      else result.set(path, initial);
    }
  }
  return { files: Object.fromEntries(result), staged: Object.fromEntries(staged), pending: [...staged.keys()], hunks };
}

/**
 * Apply a unified diff or path-labelled edit blocks to an in-memory file map.
 *
 * @param {Record<string, string>} files map of path -> content
 * @param {string} diffText unified diff string
 * @returns {{ changed: boolean, files: Record<string, string> }}
 *   `changed` is true iff at least one file was created, modified, or deleted.
 *   `files` is a new map; on failure it equals the input (no partial changes).
 */
export function applyDiff(files, diffText) {
  checkArguments('applyDiff(files, diffText)', diffText, files);
  const original = { ...files };
  const working = Object.assign(Object.create(null), files);
  // Exact counts are trusted here, as in the other runtimes' strict appliers.
  const strict = { trustCounts: true };
  const lookup = fileLookup(files);
  let filePatches;
  try {
    filePatches = parsePatchGroups(diffText, { lookup });
    for (const [filePath, sections] of filePatches) {
      lookup(filePath);
      if (!safeMapPath(filePath, hasOwn(files, filePath))) return { changed: false, files: original };
      for (const patch of sections) {
        const action = checkOperation(working[filePath], patch, strict);
        if (action === 'delete') delete working[filePath];
        if (action === 'apply') working[filePath] = applySinglePatch(working[filePath] ?? '', patch, strict);
      }
    }
  } catch (error) {
    if (error instanceof PatchError) return { changed: false, files: original };
    throw error;
  }

  // Verify that at least one file actually changed.
  let anyChange = false;
  for (const [path] of filePatches) {
    const had = hasOwn(original, path);
    const has = hasOwn(working, path);
    if (had !== has || (has && original[path] !== working[path])) {
      anyChange = true;
      break;
    }
  }

  if (!anyChange) {
    return { changed: false, files: { ...original } };
  }
  return { changed: true, files: { ...working } };
}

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
export function parsePatchHunks(patch) {
  const patchLines = contentLines(patch || '', hasLiteralCR(patch || ''));
  const indexed = hasGitIndex(patch || '');
  /** @type {ReturnType<typeof parsePatchHunks>} */
  const hunks = [];
  let i = 0;
  while (i < patchLines.length) {
    const line = patchLines[i];
    if (!isHunk(line)) {
      i += 1;
      continue;
    }
    const { match, bare, label } = readHeader(line);
    const { rows, end, atEnd } = readRows(patchLines, i);
    i = end;
    if (rows.some(doubledPlus) && !indexed && !line.endsWith('@@ *** Add File') && !literalPlus(match, rows)) return null;
    /** @type {Array<{ kind: string, text: string }>} */
    const ops = [];
    for (const pline of rows) {
      if (pline.startsWith('\\')) continue;
      if (pline.startsWith('-')) ops.push({ kind: 'del', text: pline.slice(1) });
      else if (pline.startsWith('+')) ops.push({ kind: 'add', text: pline.slice(1) });
      else if (pline.startsWith(' ')) ops.push({ kind: 'context', text: pline.slice(1) });
      else ops.push({ kind: 'context', text: pline });
    }
    hunks.push({ hint: match ? hunkOffset(match) : 0, ops, bare, label, atEnd });
  }
  return hunks;
}

/**
 * @param {string[]} lines
 * @returns {Map<string, number>}
 */
function lineCounts(lines) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const line of lines) counts.set(line, (counts.get(line) || 0) + 1);
  return counts;
}

/**
 * @param {Map<string, number>} budget
 * @param {string} text
 * @returns {boolean}
 */
function takeOne(budget, text) {
  const n = budget.get(text) || 0;
  if (n <= 0) return false;
  if (n === 1) budget.delete(text);
  else budget.set(text, n - 1);
  return true;
}

/**
 * True when `updatedLines` is `originalLines` with only the budgeted `-`
 * lines removed and the budgeted `+` lines inserted, in an order that keeps
 * every surviving line in its original relative order.
 *
 * @param {string[]} originalLines
 * @param {string[]} updatedLines
 * @param {Map<string, number>} delCounts
 * @param {string[]} additions
 * @returns {boolean}
 */
function isPlusMinusEdit(originalLines, updatedLines, delCounts, additions) {
  const delLeft = new Map(delCounts);
  const addLeft = lineCounts(additions.map(changeKey));
  let i = 0;
  let j = 0;
  while (i < originalLines.length && j < updatedLines.length) {
    if (originalLines[i] === updatedLines[j]) {
      i += 1;
      j += 1;
      continue;
    }
    if (takeOne(addLeft, changeKey(updatedLines[j]))) {
      j += 1;
      continue;
    }
    if (takeOne(delLeft, originalLines[i])) {
      i += 1;
      continue;
    }
    return false;
  }
  while (i < originalLines.length) {
    if (!takeOne(delLeft, originalLines[i])) return false;
    i += 1;
  }
  while (j < updatedLines.length) {
    if (!takeOne(addLeft, changeKey(updatedLines[j]))) return false;
    j += 1;
  }
  // A model may echo the input or return just the deletion half of an
  // edit. Every requested change must be accounted for. A line removed
  // and added back verbatim can already have matched as a surviving line.
  if (!delLeft.size) return !addLeft.size;
  const present = lineCounts(originalLines);
  for (const text of additions) {
    if (delLeft.has(text) && takeOne(present, text) && takeOne(addLeft, changeKey(text))) {
      takeOne(delLeft, text);
    }
  }
  return !delLeft.size && !addLeft.size;
}

/**
 * @param {string} text
 * @returns {string}
 */
function leadingWhitespace(text) {
  const m = /^[ \t]*/.exec(text);
  return m ? m[0] : '';
}

/**
 * Move `text` by `delta` leading spaces. A negative delta only strips spaces,
 * never tabs. Returns null when the line is not indented far enough.
 *
 * @param {string} text
 * @param {number} delta
 * @returns {string | null}
 */
function shiftIndent(text, delta) {
  if (!delta) return text;
  if (delta > 0) return `${' '.repeat(delta)}${text}`;
  const remove = -delta;
  const ws = leadingWhitespace(text);
  if (ws.length < remove || ws.slice(0, remove).includes('\t')) return null;
  return text.slice(remove);
}

/**
 * Indent deltas at which a context or deletion line equals some file line.
 * `0` always comes first, so an exact hunk keeps its current anchor.
 *
 * @param {Array<{ kind: string, text: string }>} ops
 * @param {LineIndex} index
 */
function* candidateDeltas(ops, index) {
  yield 0;
  /** @type {Set<number>} */
  const deltas = new Set();
  for (const { kind, text } of ops) {
    if (kind === 'add') continue;
    const width = leadingWhitespace(text).length;
    for (const line of index.reindented(text)) {
      const delta = leadingWhitespace(line).length - width;
      if (delta && shiftIndent(text, delta) === line) deltas.add(delta);
    }
  }
  yield* deltas;
}

const IDENT_PAIR_MIN = 0.55;

/**
 * @param {string} text
 * @returns {boolean}
 */
function isEllipsis(text) {
  const trimmed = String(text || '').trim();
  return trimmed === '...' || trimmed === '…' || trimmed === '....' || trimmed === '..';
}

/**
 * Identity ignoring whitespace and trailing semicolons. Case-sensitive, so
 * `False` and `false` stay different.
 *
 * @param {string} line
 * @returns {string}
 */
function trivialKey(line) {
  let collapsed = String(line || '').replace(/\s+/g, '');
  while (collapsed.endsWith(';')) collapsed = collapsed.slice(0, -1);
  return collapsed;
}

/**
 * Ratcliff/Obershelp match size, the same ratio basis as Python's
 * difflib.SequenceMatcher for short lines (no autojunk).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function matchingSize(a, b) {
  if (!a.length || !b.length) return 0;
  let bestLen = 0;
  let bestI = 0;
  let bestJ = 0;
  const cols = b.length;
  let prev = new Uint32Array(cols + 1);
  let cur = new Uint32Array(cols + 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= cols; j++) {
      if (a.charCodeAt(i - 1) === b.charCodeAt(j - 1)) {
        const len = prev[j - 1] + 1;
        cur[j] = len;
        if (len > bestLen) {
          bestLen = len;
          bestI = i - len;
          bestJ = j - len;
        }
      } else {
        cur[j] = 0;
      }
    }
    const swap = prev;
    prev = cur;
    cur = swap;
    cur.fill(0);
  }
  if (bestLen === 0) return 0;
  return bestLen
    + matchingSize(a.slice(0, bestI), b.slice(0, bestJ))
    + matchingSize(a.slice(bestI + bestLen), b.slice(bestJ + bestLen));
}

// Scoring is quadratic. Drift on a longer (generated or minified) line teaches nothing.
const MAX_SCORED = 1024;

// Character counts in 128 buckets, which can only overstate what two keys share.
const buckets = new Int32Array(128);
function sharedCharacters(left, right) {
  buckets.fill(0);
  let shared = 0;
  for (let i = 0; i < left.length; i++) buckets[left.charCodeAt(i) & 127]++;
  for (let i = 0; i < right.length; i++) if (buckets[right.charCodeAt(i) & 127]-- > 0) shared++;
  return shared;
}

/**
 * Similarity of two lines, given their trivial keys. The Python runtime has
 * the same length limit. A score which cannot exceed `floor` may be reported as 0.
 * @param {string} left
 * @param {string} right
 * @param {number} [floor]
 * @returns {number}
 */
function anchorScore(left, right, floor = 0) {
  if (left === right) return 1;
  const total = left.length + right.length;
  const shortest = Math.min(left.length, right.length);
  if (shortest < 4 || total - shortest > MAX_SCORED) return 0;
  if ((2 * shortest) / total <= floor || (2 * sharedCharacters(left, right)) / total <= floor) return 0;
  return (2 * matchingSize(left, right)) / total;
}

/**
 * @param {string} text
 * @returns {string[]}
 */
function identifiers(text) {
  return String(text || '').match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
}

/**
 * Map drifted diff identifiers onto the names the file actually uses.
 *
 * A context line pairs with a file line only when they are the best match
 * near the edit and contain the same number of identifiers, so
 * `database.get(user_id)` can teach `user_id` → `uid` without rewriting
 * unrelated lines. Conflicting mappings are dropped.
 *
 * @param {string[]} lines
 * @param {Array<{ kind: string, text: string }>} ops
 * @param {number} [start]
 * @param {number} [end]
 * @param {Set<string>} [conflicts]
 * @returns {Map<string, string>}
 */
function identMapForLines(lines, ops, start = 0, end = lines.length, conflicts = new Set()) {
  const from = Math.max(0, start);
  const to = Math.min(lines.length, end);
  /** @type {Map<string, string>} */
  const mapping = new Map();
  const keys = new LineIndex(lines.slice(from, to).map(trivialKey));
  for (const { kind, text } of ops) {
    if (kind !== 'context' || isEllipsis(text)) continue;
    // An equal key scores 1, which no other line can exceed.
    const key = trivialKey(text);
    let bestI = keys.at(key)[0] ?? -1;
    let bestS = bestI < 0 ? IDENT_PAIR_MIN : 1;
    for (let i = 0; bestS < 1 && i < keys.lines.length; i++) {
      const score = anchorScore(key, keys.lines[i], bestS);
      if (score > bestS) {
        bestS = score;
        bestI = i;
      }
    }
    if (bestI < 0) continue;
    const diffIds = identifiers(text);
    const fileIds = identifiers(lines[from + bestI]);
    if (diffIds.length !== fileIds.length) continue;
    for (let k = 0; k < diffIds.length; k++) {
      const src = diffIds[k];
      const dst = fileIds[k];
      if (src === dst) continue;
      const prev = mapping.get(src);
      if (prev === undefined) mapping.set(src, dst);
      else if (prev !== dst) conflicts.add(src);
    }
  }
  for (const src of conflicts) mapping.delete(src);
  // A context guess must not undo a rename the +/- rows explicitly request.
  if (mapping.size) {
    const names = kind => new Set(ops.filter(op => op.kind === kind).flatMap(op => identifiers(op.text)));
    const removed = names('del'), added = names('add');
    for (const [src, dst] of mapping) {
      if (removed.has(dst) && !added.has(dst) && !removed.has(src)) mapping.delete(src);
    }
  }
  return mapping;
}

/**
 * @param {string} text
 * @param {Map<string, string>} mapping
 * @returns {string}
 */
function applyIdentMap(text, mapping) {
  if (!mapping || mapping.size === 0) return text;
  return text.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (id) => mapping.get(id) || id);
}

/** @typedef {{text: string, source: number, added: boolean}} LocatedLine */

/**
 * Best `+`/`-` alignment of one hunk for every start, or null when a `-` line is missing.
 *
 * Context ops may be skipped when they do not equal the current file line, so
 * a stale context line is never written. `delta` is a uniform leading-space
 * shift: a diff line matches the file line `delta` spaces deeper (or shallower).
 * File lines inside the matched span are only kept (matched context) or dropped
 * (a `-` line). Added lines are emitted at that same shift.
 *
 * @param {Array<{ kind: string, text: string }>} ops
 * @param {LineIndex} index
 * @param {number} delta
 * @returns {{ texts: string[], score: Int32Array, replay: (start: number) => { replacement: LocatedLine[], from: number, to: number } } | null}
 */
function alignHunk(ops, index, delta) {
  const { lines } = index;
  const texts = ops.map(op => shiftIndent(op.text, delta));
  if (ops.some(({ kind }, k) => (kind === 'add' && texts[k] === null) || (kind === 'del' && !index.at(texts[k]).length))) {
    return null;
  }
  // Work backwards. score[i] is the most context the ops from k on can match
  // starting at file line i, or -1 when one of their `-` lines does not fit.
  const score = new Int32Array(lines.length + 1);
  /** @type {number[] | null} Lines with a score of 0 or more. Null means all. */
  let live = null;
  /** @type {Uint8Array[]} One bit per row of a context line: keep it, or skip the op. */
  const kept = new Array(ops.length);
  for (let k = ops.length - 1; k >= 0; k--) {
    const { kind } = ops[k];
    if (kind === 'add') continue;
    const rows = index.at(texts[k]);
    if (kind === 'del') {
      const after = rows.map(i => score[i + 1]);
      if (live) for (const i of live) score[i] = -1;
      else score.fill(-1);
      live = rows.filter((i, r) => (score[i] = after[r]) >= 0);
      if (!live.length) return null;
      continue;
    }
    // Rows ascend, so score[i + 1] still belongs to the ops after k.
    const bits = kept[k] = new Uint8Array((rows.length + 7) >> 3);
    for (let r = 0; r < rows.length; r++) {
      const i = rows[r], matched = score[i + 1] + 1;
      // On a tie a matching context line is kept rather than skipped.
      if (!matched || matched < score[i]) continue;
      if (live && score[i] < 0) live.push(i);
      score[i] = matched;
      bits[r >> 3] |= 1 << (r & 7);
    }
  }
  function replay(start) {
    /** @type {LocatedLine[]} */
    const replacement = [];
    let i = start, from = -1, to = start;
    for (const [k, { kind }] of ops.entries()) {
      if (kind !== 'context' && from < 0) from = i;
      if (kind === 'add') {
        replacement.push({ text: texts[k], source: Math.max(start, i - 1), added: true });
      } else if (kind === 'del') {
        i++;
      } else if (lines[i] === texts[k]) {
        const r = index.at(texts[k]).indexOf(i);
        if (kept[k][r >> 3] & (1 << (r & 7))) replacement.push({ text: lines[i], source: i++, added: false });
      }
      if (kind !== 'context') to = i;
    }
    return { replacement, from, to };
  }
  return { texts, score, replay };
}

/**
 * @param {{ matchedContext: number, start: number, delta: number }} candidate
 * @param {{ matchedContext: number, start: number, delta: number }} best
 * @param {number} hint
 * @returns {boolean}
 */
function betterAlignment(candidate, best, hint) {
  // A literal (delta 0) alignment wins outright, so an exact `-` line keeps
  // the anchor it had before indent-shifted matches existed.
  if ((candidate.delta === 0) !== (best.delta === 0)) return candidate.delta === 0;
  if (candidate.matchedContext !== best.matchedContext) {
    return candidate.matchedContext > best.matchedContext;
  }
  const candidateDist = Math.abs(candidate.start - hint);
  const bestDist = Math.abs(best.start - hint);
  if (candidateDist !== bestDist) return candidateDist < bestDist;
  return candidate.start < best.start;
}

/**
 * @param {Array<{ kind: string, text: string }>} ops
 * @param {LineIndex} index
 * @param {number} cursor
 * @param {{ hint: number, bare?: boolean, label?: string, atEnd?: boolean }} hunk
 * @returns {{
 *   skip: boolean,
 *   start: number,
 *   end: number,
 *   replacement: LocatedLine[],
 *   matchedContext: number,
 *   delta: number,
 *   relocated: boolean,
 *   adapted: boolean,
 * } | null}
 */
function locateHunk(ops, index, cursor, hunk) {
  const { lines: fileLines } = index;
  const { hint, bare, atEnd } = hunk;
  const nDel = ops.reduce((n, op) => n + (op.kind === 'del' ? 1 : 0), 0);
  const nAdd = ops.reduce((n, op) => n + (op.kind === 'add' ? 1 : 0), 0);
  const nCtx = ops.reduce((n, op) => n + (op.kind === 'context' ? 1 : 0), 0);
  if (nDel === 0 && nAdd === 0) {
    return {
      skip: true,
      start: cursor,
      end: cursor,
      replacement: [],
      matchedContext: 0,
      delta: 0,
      relocated: false,
      adapted: false,
    };
  }
  // Pure insertion with no context: the hunk header is the only anchor.
  if (nDel === 0 && nCtx === 0) {
    if ((bare && fileLines.length && !atEnd) || hint > fileLines.length + 1) return null;
    const at = atEnd && bare ? fileLines.length : Math.min(Math.max(hint, cursor), fileLines.length);
    const added = ops.filter((op) => op.kind === 'add').map((op) => op.text);
    return {
      skip: false,
      start: at,
      end: at,
      replacement: added.map(text => ({text, source: Math.max(0, at - 1), added: true})),
      matchedContext: 0,
      delta: 0,
      relocated: false,
      adapted: false,
    };
  }

  /** @type {{ start: number, end: number, replay: (start: number) => { replacement: LocatedLine[], from: number, to: number }, matchedContext: number, delta: number } | null} */
  let best = null;
  // Equally good sites of a hunk without a line number cannot be told apart by distance.
  let tied = [];
  for (const delta of candidateDeltas(ops, index)) {
    const alignment = alignHunk(ops, index, delta);
    if (!alignment) continue;
    const { texts, score, replay } = alignment;
    const consider = start => {
      const matchedContext = score[start];
      if (start < cursor || matchedContext < 0) return;
      const candidate = { start, end: start + matchedContext + nDel, replay, matchedContext, delta };
      if (bare && best && matchedContext === best.matchedContext) {
        tied.push(candidate);
      } else if (!best || betterAlignment(candidate, best, hint)) {
        best = candidate;
        tied = [best];
      }
    };
    const old = new Set(texts.filter((_, k) => ops[k].kind !== 'add'));
    for (const text of old) index.at(text).forEach(consider);
    if (nAdd > 0) consider(fileLines.length);
    // betterAlignment never prefers another delta over a match at 0.
    if (best?.delta === 0) break;
  }

  if (!best) return null;
  if (bare) {
    const sites = narrowSites(hunk.label ? tied.map(site => ({ ...site, ...site.replay(site.start) })) : tied, hunk, index);
    if (sites.length !== 1) return null;
    best = sites[0];
  }
  // A pure insertion whose context matched nothing has no safe anchor.
  if (nDel === 0 && best.matchedContext === 0 && nCtx > 0) return null;
  const { replay, ...site } = best;
  const adapted = adaptHunkAdditions({ ...site, replacement: replay(site.start).replacement }, ops, fileLines);
  return { skip: false, ...adapted, relocated: best.start !== hint };
}

/**
 * Rewrite '+' lines when drifted context reveals a rename. File lines that
 * were kept as context are not touched.
 *
 * @param {{ start: number, end: number, replacement: LocatedLine[], matchedContext: number, delta: number }} best
 * @param {Array<{ kind: string, text: string }>} ops
 * @param {string[]} fileLines
 * @returns {{ start: number, end: number, replacement: LocatedLine[], matchedContext: number, delta: number, adapted: boolean }}
 */
function adaptHunkAdditions(best, ops, fileLines) {
  const mapping = identMapForLines(fileLines, ops, best.start - 40, best.end + 40);
  if (mapping.size === 0) return { ...best, adapted: false };
  let adapted = false;
  const replacement = best.replacement.map(line => {
    if (!line.added) return line;
    const text = applyIdentMap(line.text, mapping);
    if (text !== line.text) adapted = true;
    return { ...line, text };
  });
  return { ...best, replacement, adapted };
}

/**
 * Replay a patch's `+`/`-` lines, allowing one indent shift per hunk and a
 * match away from the hunk header.
 *
 * @param {string} originalContent
 * @param {string[]} originalLines
 * @param {NonNullable<ReturnType<typeof parsePatchHunks>>} hunks
 * @returns {{ content: string, shifted: boolean, relocated: boolean, adapted: boolean } | null}
 */
function walkIntent(originalContent, originalLines, hunks, literalCR) {
  const originalNoTrailingNewline =
    !!originalContent && !(literalCR ? originalContent.endsWith('\n') : /[\r\n]$/.test(originalContent));
  let endsWithoutNewline = false;
  const ending = sourceEndings(originalContent || '', literalCR);
  const newLines = [];
  let cursor = 0;
  let shifted = false;
  let relocated = false;
  let adapted = false;
  const index = new LineIndex(originalLines);

  const pushOriginal = (k) => {
    newLines.push(originalLines[k] + ending(k));
    endsWithoutNewline = k === originalLines.length - 1 && originalNoTrailingNewline;
  };

  for (const hunk of hunks) {
    const located = locateHunk(hunk.ops, index, cursor, hunk);
    if (!located) return null;
    if (located.skip) continue;
    if (located.delta) shifted = true;
    if (located.relocated) relocated = true;
    if (located.adapted) adapted = true;
    for (let k = cursor; k < located.start; k++) pushOriginal(k);
    for (const line of located.replacement) {
      newLines.push(line.text + ending(line.source));
      endsWithoutNewline = !line.added && line.source === originalLines.length - 1 && originalNoTrailingNewline;
    }
    cursor = located.end;
  }

  for (let k = cursor; k < originalLines.length; k++) pushOriginal(k);

  const content = joinOutput(newLines, endsWithoutNewline, literalCR);
  return { content, shifted, relocated, adapted };
}

// Translate a diff's named changes to comparable keys. Kept lines still
// compare verbatim. Quotes, whitespace and trailing semicolons may drift on
// a changed line. A missing '-' may also sit beside unique hunk context.
function changeKey(line) {
  return trivialKey(line).replace(/"/g, "'");
}

function modelDeletions(hunks, originalLines) {
  const present = new Set(originalLines);
  const positions = new Map();
  originalLines.forEach((line, i) => {
    const key = changeKey(line);
    positions.set(key, positions.has(key) ? -1 : i);
  });
  const deletions = [];
  for (const { hint, ops } of hunks) {
    const oldSide = ops.filter((op) => op.kind !== 'add');
    const hasContext = oldSide.some((op) => op.kind === 'context');
    oldSide.forEach(({ kind, text }, i) => {
      if (kind !== 'del') return;
      let deletion = text;
      const key = changeKey(text);
      if (!present.has(text) && positions.get(key) >= 0) {
        deletion = originalLines[positions.get(key)];
      } else if (!positions.has(key)) {
        const candidates = new Set();
        for (const offset of [-1, 1]) {
          const neighbor = oldSide[i + offset];
          if (neighbor?.kind !== 'context' || !neighbor.text.trim()) continue;
          const anchor = positions.get(changeKey(neighbor.text));
          if (anchor >= 0) candidates.add(anchor - offset);
        }
        // A context-free hunk can identify a close spelling at its header.
        if (!hasContext) candidates.add(hint + i);
        if (candidates.size === 1) {
          const [index] = candidates;
          const candidate = originalLines[index];
          const minScore = hasContext ? 0.8 : 0.91;
          if (candidate !== undefined && (key.toLowerCase() === changeKey(candidate).toLowerCase()
              || anchorScore(trivialKey(text), trivialKey(candidate)) >= minScore)) {
            deletion = candidate;
          }
        }
      }
      deletions.push(deletion);
    });
  }
  return deletions;
}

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
export function diffOutputViolatesIntent(originalContent, updatedContent, patch) {
  const hunks = parsePatchHunks(patch);
  const additions = [];
  const bodySize = (text) => [...text.replace(/\s/g, '')].length;
  const oldSize = bodySize(originalContent || '');
  let expectedSize = oldSize;
  for (const hunk of hunks || []) {
    for (const { kind, text } of hunk.ops) {
      if (kind === 'del') {
        expectedSize -= bodySize(text);
      } else if (kind === 'add') {
        additions.push(text);
        expectedSize += bodySize(text);
      }
    }
  }

  // Match Python's output_collapsed, including on unparseable hunks.
  const newSize = bodySize(updatedContent || '');
  if (oldSize && (!newSize || newSize * 2 < expectedSize)) return true;
  if (!hunks || !hunks.length) return false;

  const literalCR = hasLiteralCR(patch);
  const originalLines = contentLines(originalContent || '', literalCR);
  const updatedLines = contentLines(updatedContent || '', literalCR);
  const walked = walkIntent(originalContent, originalLines, hunks, literalCR);
  if (walked) {
    const expected = contentLines(walked.content, literalCR);
    return expected.length !== updatedLines.length || expected.some((line, i) => line !== updatedLines[i]);
  }
  const deletions = modelDeletions(hunks, originalLines);
  return !isPlusMinusEdit(originalLines, updatedLines, lineCounts(deletions), additions);
}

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
export function applyIntentIgnoringBadContext(originalContent, patch) {
  const hunks = parsePatchHunks(patch);
  if (!hunks || hunks.length === 0) return null;
  const literalCR = hasLiteralCR(patch);
  const originalLines = contentLines(originalContent || '', literalCR);
  const walked = walkIntent(originalContent, originalLines, hunks, literalCR);
  if (!walked) return null;
  return walked.content;
}

/**
 * Deterministic +/- apply that rewrote at least one added identifier onto
 * a name the file already uses. Null when the hunk cannot be anchored or
 * when no identifier changed, so the caller can still ask the model.
 *
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null}
 */
export function applyAdaptedIdentifiers(originalContent, patch) {
  // Fuzzy replay cannot infer which emitted line an EOF marker annotates.
  if (/^\\ No newline at end of file$/m.test(patch)) return null;
  const hunks = parsePatchHunks(patch);
  if (!hunks || hunks.length === 0) return null;
  const literalCR = hasLiteralCR(patch);
  const originalLines = contentLines(originalContent || '', literalCR);
  const walked = walkIntent(originalContent, originalLines, hunks, literalCR);
  if (!walked || !walked.adapted) return null;
  return walked.content;
}

/**
 * Place additions beside the file's own context lines. Each anchor is the
 * highest-scoring remaining line in file order. At least half must agree.
 * @param {string[]} lines
 * @param {() => string[]} lineKeys the trivial key of every line
 * @param {Array<{kind: string, text: string}>} ops
 * @param {number} cursor
 */
function anchorAdditions(lines, lineKeys, ops, cursor) {
  const keys = lineKeys();
  function insertionSites(backwards) {
    const sites = [];
    let pending = [];
    let last = backwards ? lines.length : cursor - 1;
    const step = backwards ? -1 : 1;
    let contexts = 0;
    let matched = 0;
    for (const { kind, text } of backwards ? [...ops].reverse() : ops) {
      if (kind === 'add') {
        pending.push(text);
        continue;
      }
      if (isEllipsis(text)) continue;
      contexts++;
      // The nearest equal key scores 1, which no other line can exceed.
      const key = trivialKey(text);
      let best = !backwards ? keys.indexOf(key, last + 1) : last > cursor ? keys.lastIndexOf(key, last - 1) : -1;
      if (best < cursor) best = -1;
      let bestScore = best < 0 ? 0.91 - Number.EPSILON : 1; // 0.91 itself is enough.
      for (let i = last + step; bestScore < 1 && i >= cursor && i < lines.length; i += step) {
        const score = anchorScore(key, keys[i], bestScore);
        if (score > bestScore) {
          best = i;
          bestScore = score;
        }
      }
      if (best < 0) continue;
      matched++;
      last = best;
      for (const line of pending) sites.push({ at: last + Number(backwards), line });
      pending = [];
    }
    if (!matched || matched * 2 < contexts) return null;
    for (const line of pending) sites.push({ at: last + Number(!backwards), line });
    return backwards ? sites.reverse() : sites;
  }

  const sites = insertionSites(false);
  if (!sites) return null;
  const reverse = insertionSites(true);
  if (!reverse || sites.some((site, i) => site.at !== reverse[i].at)) return null;
  const start = sites[0].at;
  let end = start;
  const replacement = [];
  for (const { at, line } of sites) {
    while (end < at) {
      replacement.push({ text: lines[end], source: end });
      end++;
    }
    replacement.push({ text: line, source: Math.max(0, at - 1) });
  }
  return { start, end, replacement };
}

// Trim blanks at both ends, then semicolons. A /[ \t]+$/ search is quadratic
// in an interior run of spaces.
function replacementBody(text) {
  let start = 0, end = text.length;
  while (start < end && ' \t'.includes(text[start])) start++;
  while (end > start && ' \t'.includes(text[end - 1])) end--;
  while (end > start && text[end - 1] === ';') end--;
  return text.slice(start, end);
}

/**
 * Locate one contiguous +/- edit, using surrounding context only to break
 * ties between deletion sites. Never copy stale context into the file.
 * @param {LineIndex} index
 * @param {() => string[]} lineKeys the trivial key of every line
 * @param {(block: string[], from: number) => Iterable<number>} bodySites sites of replacement bodies
 * @param {{ops: Array<{kind: string, text: string}>, bare?: boolean, label?: string, atEnd?: boolean}} hunk
 * @param {number} cursor
 */
function anchorReplacement(index, lineKeys, bodySites, hunk, cursor) {
  const { lines } = index;
  const { ops } = hunk;
  const first = ops.findIndex(op => op.kind !== 'context');
  let last = ops.length - 1;
  while (ops[last].kind === 'context') last--;
  if (ops.slice(first, last + 1).some(op => op.kind === 'context')) return null;

  const removed = ops.filter(op => op.kind === 'del').map(op => op.text);
  const added = ops.filter(op => op.kind === 'add').map(op => op.text);
  const before = ops.slice(0, first).map(op => op.text);
  const after = ops.slice(last + 1).map(op => op.text);
  const candidates = [];
  for (const i of bodySites(removed.map(replacementBody), cursor)) {
    candidates.push(i);
    if (candidates.length > 32) return null;
  }
  if (!candidates.length) return null;
  // A context line which is nowhere in the file cannot confirm any candidate.
  const known = contexts => contexts.filter(text => !isEllipsis(text)).map(trivialKey).filter(key => lineKeys().includes(key));
  function confirmations(contexts, start, end) {
    let count = 0;
    for (const key of contexts) {
      const i = lineKeys().indexOf(key, start);
      if (i < 0 || i >= end) continue;
      count++;
      start = i + 1;
    }
    return count;
  }
  let start = candidates[0];
  if (candidates.length > 1) {
    const above = known(before), below = known(after);
    const scores = candidates.map(i =>
      confirmations(above, cursor, i) + confirmations(below, i + removed.length, lines.length));
    const best = Math.max(...scores);
    if (scores.indexOf(best) !== scores.lastIndexOf(best)) return null;
    start = candidates[scores.indexOf(best)];
  }
  const end = start + removed.length;
  // The context must not contradict the label.
  const sites = candidates.map(i => ({ start: i, end: i + removed.length }));
  if (hunk.bare && !narrowSites(sites, hunk, index).some(site => site.start === start)) return null;
  let oldPrefix = leadingWhitespace(removed[0]);
  let newPrefix = leadingWhitespace(lines[start]);
  while (oldPrefix && newPrefix && oldPrefix.at(-1) === newPrefix.at(-1)) {
    oldPrefix = oldPrefix.slice(0, -1);
    newPrefix = newPrefix.slice(0, -1);
  }
  const translate = text => text.startsWith(oldPrefix) ? newPrefix + text.slice(oldPrefix.length) : null;
  if (removed.some((text, j) => translate(leadingWhitespace(text)) !== leadingWhitespace(lines[start + j]))) {
    return null;
  }
  const conflicts = new Set();
  const mapping = identMapForLines(lines, ops, start - 40, end + 40, conflicts);
  const replacement = [];
  for (const text of added) {
    if (identifiers(text).some(word => conflicts.has(word))) return null;
    const shifted = text ? translate(text) : '';
    if (shifted === null) return null;
    replacement.push({text: applyIdentMap(shifted, mapping), source: Math.min(start + replacement.length, end - 1)});
  }
  return { start, end, replacement };
}

/**
 * Last deterministic smartapply step, shared with Python's apply_changes_only.
 * Each hunk must have a unique best deletion site or sufficiently matching
 * insertion context. An unanchored hunk sends the whole file to the model.
 * @param {string} original
 * @param {string} patch
 * @returns {string | null}
 */
export function applyChangesOnly(original, patch) {
  // Fuzzy replay cannot infer which emitted line an EOF marker annotates.
  if (/^\\ No newline at end of file$/m.test(patch)) return null;
  const hunks = parsePatchHunks(patch);
  if (!hunks?.length) return null;
  const literalCR = hasLiteralCR(patch);
  const lines = contentLines(original, literalCR);
  const ending = sourceEndings(original, literalCR);
  const index = new LineIndex(lines);
  // Every hunk shares these, but often neither is needed.
  let keys, bodies;
  const lineKeys = () => keys ??= lines.map(trivialKey);
  function bodySites(block, from) {
    bodies ??= new LineIndex(lines.map(replacementBody));
    return worthIndexing(hunks) ? indexedSites(bodies, block, from) : blockSites(bodies.lines, block, from);
  }
  const pieces = [];
  let cursor = 0;
  let hasOps = false;
  for (const hunk of hunks) {
    const { ops } = hunk;
    if (ops.length) hasOps = true;
    let edit;
    if (ops.some(op => op.kind === 'del')) edit = anchorReplacement(index, lineKeys, bodySites, hunk, cursor);
    else if (ops.some(op => op.kind === 'add')) edit = anchorAdditions(lines, lineKeys, ops, cursor);
    else continue;
    if (!edit || (hunk.bare && !narrowSites([edit], hunk, index).length)) return null;
    for (let i = cursor; i < edit.start; i++) pieces.push(lines[i] + ending(i));
    for (const line of edit.replacement) pieces.push(line.text + ending(line.source));
    cursor = edit.end;
  }
  if (!hasOps) return null;
  for (let i = cursor; i < lines.length; i++) pieces.push(lines[i] + ending(i));
  const unterminated = literalCR ? !original.endsWith('\n') : !/[\r\n]$/.test(original);
  return joinOutput(pieces, unterminated, literalCR);
}
