/**
 * Diff parsing and in-memory diff application, ported from gptdiff's
 * applydiff.py. The browser has no filesystem, so `applyDiff` operates on a
 * plain `{ path: content }` map instead of a project directory on disk.
 */

import { SEARCH, applyEditBlocks, elidesFile, isParsedEditBlock, readEditBlocks } from './editblocks.js';
import { extractDiffBlocks, splitLines } from './text.js';
import { anchorHunks, changedRows, narrowSites, repeated } from './anchored.js';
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
  const groups = parsePatchGroups(diffText, { complete: true }); // Only an apply function judges that.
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

// The same with the misspelled pairs that models write. They count beside a fence.
const isLooseHeader = (lines, i) => isPatchHeader(lines, i) || !!headerPair(lines, i);

// A Markdown file can contain a diff fence as hunk context. Unwrap only
// when no patch header precedes the first fence. An unindented ```diff fence is
// no hunk row, so it still overrides a raw sketch above it.
function unwrapFences(diffText, complete) {
  if (!diffText.includes('```') || /^(?:diff --git |a\/|---?\s|@@|\*\*\* Begin Patch)/.test(trimStart(diffText))) return diffText;
  const lines = splitLines(diffText);
  const header = lines.findIndex((_, i) => isPatchHeader(lines, i));
  const fence = lines.findIndex(line => trimStart(line).startsWith('```'));
  if (header >= 0 && header < fence && !/^```[ \t]*diff\b/.test(lines[fence])) return diffText;
  const { text, rest, open } = labelPatchFences(diffText);
  const blocks = extractDiffBlocks(text);
  const body = blocks.join('\n');
  const rows = splitLines(body);
  const hasPatch = rows.some((line, i) => line.startsWith('@@') || isPatchHeader(rows, i));
  if (!blocks.length || !(hasPatch || header < 0)) return diffText;
  if (open && !complete) throw new PatchError('Unclosed diff fence');
  const outside = rest.findIndex((line, i) => line === SEARCH || isLooseHeader(rest, i));
  if (outside >= 0 && (/^(?:<|\*)/.test(rest[outside]) || rest.some((line, i) => i > outside && line.startsWith('@@')))) {
    throw new PatchError('Edits outside the diff fences');
  }
  return body;
}

// Models also wrap a patch in a bare or ```patch fence. Label these like ```diff
// fences. `rest` holds the lines below the first of them which belong to none.
// `open` tells that the last one is never closed.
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
  return { text: lines.join('\n'), rest, open: indent !== null };
}

function patchBelow(lines, i) {
  while (i < lines.length && !trim(lines[i])) i++;
  return i < lines.length && isLooseHeader(lines, i);
}

// GNU diff -N marks an absent file with the Unix epoch instead of /dev/null.
function isEpoch(header) {
  const stamp = /\t([0-9]{4}-[0-9]{2}-[0-9]{2}) ((?:[01][0-9]|2[0-3]):[0-9]{2}:[0-9]{2})(?:\.0+)? ([-+][0-9]{2})([0-9]{2})[ \t]*$/.exec(header);
  return !!stamp && Date.parse(`${stamp[1]}T${stamp[2]}${stamp[3]}:${stamp[4]}`) === 0;
}

/**
 * `lookup` returns a file's current text. It settles headers which could also be
 * content, or name a real a/ or b/ directory. `ambiguous` collects unsettled paths.
 * `complete` tells that the text cannot be cut off.
 * @typedef {{anchored?: boolean, lookup?: (path: string | null) => string | undefined, ambiguous?: Set<string>, complete?: boolean}} ParseOptions
 * @param {string} diffText
 * @param {ParseOptions} [options]
 * @returns {Array<[string,string[]]>}
 * @throws {PatchError} Anchored callers never get an empty list for a refused reply.
 */
export function parsePatchGroups(diffText, options = {}) {
  const { anchored = false } = options;
  if (anchored && diffText.includes('\0')) throw new PatchError('Invalid patch');
  if (diffText.startsWith('\ufeff')) diffText = diffText.slice(1);
  /** @type {{text: string, framing: string | null, open: boolean}[] | undefined} */
  const patches = anchored ? [] : undefined;
  const edits = readEditBlocks(diffText, false, patches, options.complete);
  if (anchored && edits?.length === 0) throw new PatchError('Incomplete, unlabelled or mixed edit formats');
  if (edits !== null) {
    // The edit-block protocol already replays all blocks for one path atomically.
    return groupSections(edits.map(({path, patch}) => [path, patch]))
      .map(([path, blocks]) => [path, [blocks.join('\n')]]);
  }

  const raw = patches ? diffText : unwrapFences(diffText, options.complete);
  const parts = patches?.length ? patches : [{ text: raw, framing: lineFraming(diffText), open: raw === diffText }];
  const sections = parts.flatMap(({ text, framing }) => parseSections(text, framing, options));
  // Only the end of an unfenced reply can be missing. An envelope has its own end.
  const { text, open } = parts.at(-1);
  if (open && !options.complete && sections.length && !splitLines(text).some(line => trimEnd(line) === '*** Begin Patch')) {
    const [path, last] = sections.at(-1);
    inSection(path, null, () => refuseCutOff(last));
  }
  return groupSections(sections);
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

/**
 * Refuse a text that stops in the middle of an edit. Counts alone do not show it,
 * since models miscount often. But then they miss the same number of old and new
 * rows, because the context is wrong. Lost changes make these numbers differ, or
 * leave only context. A new file has no old rows to compare. A deletion has to
 * match the whole file.
 * @param {string} text
 * @throws {PatchError}
 */
function refuseCutOff(text) {
  const lines = contentLines(text, hasLiteralCR(text));
  let end = lines.length;
  while (end && /^\r?$/.test(lines[end - 1])) end--; // A row with a space is context.
  let start = end - 1;
  while (start > 0 && !lines[start].startsWith('@@')) start--;
  const header = lines[start]?.match(HUNK_HEADER_RE);
  if (!header || header[1] === undefined || header[3] === undefined || header[2] === '0') return;
  if (DELETE_HEADER.test(lines[start - 1] ?? '')) return;
  const rows = lines.slice(start + 1, end).filter(row => row[0] !== '\\');
  const missing = (count, marker) => Number(count ?? 1) - rows.filter(row => row[0] !== marker).length;
  const old = missing(header[2], '+'), next = missing(header[4], '-');
  const isChange = row => /^[-+]/.test(row);
  const lost = rows.some(isChange) ? isChange(rows.at(-1)) && old !== next : old + next > 0;
  if (old >= 0 && next >= 0 && lost) throw new PatchError('The last hunk is cut off', { reason: 'malformed_hunk' });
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
 * diffs frequently get slightly wrong. If these lines occur more than once, the
 * `@@` start line has to name one of the copies. A bare `@@` must match one
 * position, or be settled by its label or End of File marker. The full block of
 * context and deletion lines must match exactly, so a hunk that does not apply
 * cleanly returns `null` instead of silently corrupting the file. So does a hunk
 * whose added lines may already be there, or a patch that stops inside a hunk.
 *
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null} the patched content, or null if the patch fails
 */
export function applyPatchToFile(originalContent, patch) {
  try {
    refuseCutOff(patch);
    return replayPatch(originalContent, patch);
  } catch (error) {
    if (error instanceof PatchError) return null;
    throw error;
  }
}

/**
 * Like applyPatchToFile, but throws if the added rows may already be there.
 * @param {string} originalContent
 * @param {string} patch
 * @returns {string | null}
 * @throws {PatchError}
 */
export function applyExact(originalContent, patch) {
  try {
    return replayPatch(originalContent, patch);
  } catch (error) {
    if (error instanceof PatchError && error.reason !== ALREADY_THERE) return null;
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
  const block = old.map(op => op.text);
  const marked = ops.some(op => op.noNewline);
  const site = start => ({ start, end: start + old.length });
  const atLastLine = ({ end }) => end === lines.length;
  const matches = indexed ? indexedSites(index, block, cursor) : blockSites(lines, block, cursor);
  let sites, several;
  if (bare) {
    sites = Array.from(matches, site);
    several = sites.length > 1;
    // Git marks the last old row if the file lacks a final line break, and the last
    // added row if the result does. Without a line number that selects the last line.
    const next = ops.filter(op => op.kind !== 'del').at(-1);
    const selects = old.at(-1).noNewline ? unterminated : next?.kind === 'add' && next.noNewline;
    if (selects && sites.some(atLastLine)) sites = sites.filter(atLastLine);
    const kept = narrowSites(sites.map(site => ({ ...site, ...changedRows(ops, site) })), hunk, index);
    if (sites.length && !kept.length) {
      throw new PatchError('The hunk label rules out every match', { code: 'no_match', reason: 'label_mismatch' });
    }
    sites = kept;
  } else {
    // The line number has to name one of several copies. A near one proves nothing. If
    // it names none, a marker on the last old row of an unterminated file selects the end.
    const named = [hint, ...old.at(-1).noNewline && unterminated ? [lines.length - old.length] : []]
      .find(start => start >= cursor && block.every((text, i) => lines[start + i] === text));
    sites = named === undefined ? [] : [site(named)];
    if (!sites.length || marked) {
      const [first, second] = matches;
      several = second !== undefined;
      if (!several && first !== undefined) sites = [site(first)];
    }
  }
  if (!sites.length && !several) throw new PatchError('No match for a hunk', { code: 'no_match' });
  // Any other marker is wrong, or contradicts the line number or the label. It is
  // ignored if the old rows occur once. Otherwise no copy fits all the evidence.
  if (sites.length !== 1 || (several && marked && !atLastLine(sites[0]))) {
    throw new PatchError('Several places match a hunk', { code: 'ambiguous' });
  }
  refuseRepeated(lines, ops, sites[0]);
  return sites[0].start;
}

const ALREADY_THERE = 'already_there';

/** @param {string[]} lines @param {import('./anchored.js').Operation[]} ops @param {{start: number, end: number}} site */
function refuseRepeated(lines, ops, site) {
  if (!repeated(lines, ops, site).length) return;
  throw new PatchError('The added lines may already be there', { code: 'ambiguous', reason: ALREADY_THERE });
}

/**
 * Whether a marker on the last added row removes the final line break. If the last
 * old row is marked in a terminated file, that is a mistake, and so is its copy on
 * the new row. But a diff repeats a row only to change the line break.
 * @param {import('./anchored.js').Operation[]} ops
 * @param {boolean} unterminated whether the file lacks a final line break
 */
function dropsNewline(ops, unterminated) {
  const old = ops.filter(op => op.kind !== 'add').at(-1), next = ops.filter(op => op.kind !== 'del').at(-1);
  return unterminated || !old?.noNewline
    || (old.kind === 'del' && next?.kind === 'add' && old.text === next.text);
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

  const unterminated =
    !!originalContent && !(literalCR ? originalContent.endsWith('\n') : /[\r\n]$/.test(originalContent));
  if (anchored) {
    hunks = anchorHunks(originalContent, originalLines, hunks, unterminated, literalCR || hasGitIndex(patch), plan);
    if (!hunks) return null;
  }
  const index = new LineIndex(originalLines), indexed = worthIndexing(hunks);
  return mark + replayHunks(originalContent, originalLines, hunks, literalCR,
    (hunk, cursor) => anchored ? hunk.hint : locateExact(hunk, index, cursor, indexed, unterminated));
}

/**
 * Write out hunks whose old rows are in the file, at the rows that `locate` returns.
 * @param {string} original
 * @param {string[]} lines
 * @param {{hint: number, ops: import('./anchored.js').Operation[]}[]} hunks
 * @param {boolean} literalCR
 * @param {(hunk: any, cursor: number) => number} locate
 */
function replayHunks(original, lines, hunks, literalCR, locate) {
  // Track whether the final line pushed to `newLines` should be left without a
  // trailing newline in the reassembled output. This is true either because
  // the patch marks that added line with "\ No newline at end of file" (see
  // dropsNewline), or because the line is carried over verbatim from the
  // original file's own unmodified last line and the original file itself had
  // no trailing newline.
  const unterminated = !!original && !(literalCR ? original.endsWith('\n') : /[\r\n]$/.test(original));
  let endsWithoutNewline = false;

  const ending = sourceEndings(original, literalCR);
  const newLines = [];
  let cursor = 0;

  const pushOriginal = (k) => {
    newLines.push(lines[k] + ending(k));
    endsWithoutNewline = k === lines.length - 1 && unterminated;
  };

  for (const hunk of hunks) {
    const pos = locate(hunk, cursor);
    const drops = dropsNewline(hunk.ops, unterminated);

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
        endsWithoutNewline = !!op.noNewline && drops;
      } else if (op.kind === 'del') {
        if (added) {
          removedStart = idx;
          added = 0;
        }
        idx += 1; // consume the original line without emitting it
      } else {
        pushOriginal(idx); // context: keep the original line
        if (op.noNewline) endsWithoutNewline = unterminated;
        idx += 1;
        removedStart = idx;
        added = 0;
      }
    }
    cursor = idx;
  }

  // Append remaining original lines.
  for (let k = cursor; k < lines.length; k++) pushOriginal(k);

  return joinOutput(newLines, endsWithoutNewline, literalCR);
}

// parseDiffPerFile exposes one joined string per path. Low-level consumers
// can pass that string back to the single-file APIs without losing boundaries.
function singleFileSections(patch, content = undefined) {
  if (!/^\ufeff?(?:diff --git |---?\s|a\/|\*\*\* Begin Patch)/.test(patch)) return [patch];
  const groups = parsePatchGroups(patch, { lookup: () => content, complete: true });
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
    if (original && elidesFile(original, edits)) throw new PatchError('The whole-file block leaves out part of the file');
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
  // Additions alone can create a file. Old rows need one.
  if (original === undefined && (hunkless || !hasRows(patch) || hasRows(patch, /^[- ]/)
      || (options.anchored && !options.additionsCreate))) {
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
  const local = applyExact(originalContent || '', patch) ?? applyChangesOnly(originalContent || '', patch);
  if (local !== null) {
    const expected = contentLines(local, literalCR);
    return expected.length !== updatedLines.length || expected.some((line, i) => line !== updatedLines[i]);
  }
  const deletions = modelDeletions(hunks, originalLines);
  return !isPlusMinusEdit(originalLines, updatedLines, lineCounts(deletions), additions);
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

// A name, a keyword, or a word of a string or comment.
const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;
const words = text => text.match(WORD) ?? [];
const hasText = text => /[A-Za-z0-9]/.test(text);
// Rows with the same shape differ at most in their names.
const shape = text => replacementBody(text).replace(WORD, '\0');

/** The other forms in which the looser matchers compare the lines of one file. */
class DriftIndex extends LineIndex {
  /** @param {string[]} lines @param {boolean} indexed whether many hunks search them */
  constructor(lines, indexed) {
    super(lines);
    this.indexed = indexed;
    /** @type {Map<(line: string) => string, LineIndex>} */
    this.views = new Map();
  }

  /** @param {(line: string) => string} form */
  view(form) {
    let view = this.views.get(form);
    if (!view) this.views.set(form, view = new LineIndex(this.lines.map(form)));
    return view;
  }

  /** @param {(line: string) => string} form @param {string[]} block @param {number} from */
  sites(form, block, from) {
    const view = this.view(form), rows = block.map(form);
    return this.indexed ? indexedSites(view, rows, from) : blockSites(view.lines, rows, from);
  }
}

/**
 * The one change of indentation that turns rows of a hunk into rows of the file.
 * @param {[string, string][]} pairs
 * @returns {((text: string) => string | null) | null}
 */
function indentShift(pairs) {
  const used = pairs.filter(([text]) => replacementBody(text));
  let [from, to] = (used[0] ?? pairs[0]).map(leadingWhitespace);
  while (from && to && from.at(-1) === to.at(-1)) [from, to] = [from.slice(0, -1), to.slice(0, -1)];
  const shift = text => !text ? '' : text.startsWith(from) ? to + text.slice(from.length) : null;
  return used.every(([text, line]) => {
    const indent = leadingWhitespace(text);
    return indent.startsWith(from) && to + indent.slice(from.length) === leadingWhitespace(line);
  }) ? shift : null;
}

/**
 * A drifted hunk in place. `rows` holds a file row for each operation: that of an
 * old row, or the one an added row goes above. It is undefined for stale context.
 * @typedef {{rows: (number | undefined)[], shift: (text: string) => string | null}} Placement
 */

/** For each start, how many old rows are there. A row with many copies tells nothing. */
function countFits(old, index) {
  const bodies = index.view(replacementBody), fits = new Map();
  for (const [i, { text }] of old.entries()) {
    const rows = hasText(text) ? bodies.at(replacementBody(text)) : [];
    if (rows.length <= 32) for (const row of rows) fits.set(row - i, (fits.get(row - i) ?? 0) + 1);
  }
  return fits;
}

/**
 * Find a hunk whose context differs only by consistently renamed names. One with
 * separate changes has to use such a name in an added row.
 * @returns {Placement | null}
 */
function renamedSite(hunk, index, cursor) {
  const { ops } = hunk;
  const old = ops.filter(op => op.kind !== 'add');
  if (!old.some(op => op.kind === 'context')) return null;
  const bodies = index.view(replacementBody), wanted = old.map(op => replacementBody(op.text));
  const same = (start, i) => bodies.lines[start + i] === wanted[i];
  const shapes = old.map(op => shape(op.text));
  let found = [];
  for (const start of [...countFits(old, index).keys()].sort((a, b) => a - b)) {
    if (start < cursor || start + old.length > index.lines.length
        || shapes.some((text, i) => shape(index.lines[start + i]) !== text)) continue;
    const names = new Map(), sources = new Map();
    const fits = old.every(({ kind, text }, i) => {
      // A stale row which still exists elsewhere was moved or copied, not renamed.
      if (!same(start, i) && (kind === 'del' || bodies.at(wanted[i]).length)) return false;
      const to = words(index.lines[start + i]);
      return words(text).every((word, j) => {
        if (!names.has(word) && !sources.has(to[j])) {
          names.set(word, to[j]);
          sources.set(to[j], word);
        }
        return names.get(word) === to[j] && sources.get(to[j]) === word;
      });
    });
    const shift = fits && indentShift(old.map((op, i) => [op.text, index.lines[start + i]]));
    if (shift) found.push({ start, end: start + old.length, shift, names });
    if (found.length > 1 && !hunk.bare) return null;
  }
  if (hunk.bare) found = narrowSites(found.map(site => ({ ...site, ...changedRows(ops, site) })), hunk, index);
  if (found.length !== 1) return null;
  let { start: at, names, shift } = found[0];
  const changed = [...ops.keys()].filter(k => ops[k].kind !== 'context');
  const renames = op => op.kind === 'add' && words(op.text).some(word => (names.get(word) ?? word) !== word);
  if (changed.length <= changed.at(-1) - changed[0] && !ops.some(renames)) return null;
  return { rows: ops.map(op => op.kind === 'add' ? at : at++), shift };
}

/**
 * Whether the old rows fit another place apart from `start` at least as well, except
 * that its rows only resemble the deleted ones. Then those were changed there, and
 * the rows at `start` are another copy.
 */
function changedElsewhere(ops, start, index) {
  const old = ops.filter(op => op.kind !== 'add');
  const keys = index.view(trivialKey).lines, fits = [...countFits(old, index)];
  const near = at => Math.abs(at - start) < old.length;
  const here = fits.reduce((most, [at, count]) => near(at) ? Math.max(most, count) : most, 0);
  const resembles = at => old.every(({ kind, text }, i) => kind === 'context'
    || anchorScore(trivialKey(text), keys[at + i] ?? '', IDENT_PAIR_MIN) > IDENT_PAIR_MIN);
  return fits.some(([at, count]) => count > here && !near(at) && resembles(at));
}

/**
 * Locate one contiguous +/- edit by its deleted rows, using surrounding context
 * only to break ties. Never copy stale context into the file.
 * @returns {Placement | null}
 */
function replacementSite(hunk, index, cursor) {
  const { lines } = index;
  const { ops } = hunk;
  const first = ops.findIndex(op => op.kind !== 'context');
  let last = ops.length - 1;
  while (ops[last].kind === 'context') last--;
  const edit = ops.slice(first, last + 1);
  if (edit.some(op => op.kind === 'context')) return null;

  const removed = edit.filter(op => op.kind === 'del').map(op => op.text);
  const candidates = [];
  for (const i of index.sites(replacementBody, removed, cursor)) {
    candidates.push(i);
    if (candidates.length > 32) return null;
  }
  if (!candidates.length) return null;
  const keys = index.view(trivialKey).lines;
  // A context line which is nowhere in the file cannot confirm any candidate.
  const known = contexts => contexts.filter(op => !isEllipsis(op.text)).map(op => trivialKey(op.text))
    .filter(key => key && keys.includes(key));
  function confirmations(contexts, start, end) {
    let count = 0;
    for (const key of contexts) {
      const i = keys.indexOf(key, start);
      if (i < 0 || i >= end) continue;
      count++;
      start = i + 1;
    }
    return count;
  }
  let start = candidates[0];
  if (candidates.length > 1) {
    const above = known(ops.slice(0, first)), below = known(ops.slice(last + 1));
    const scores = candidates.map(i =>
      confirmations(above, cursor, i) + confirmations(below, i + removed.length, lines.length));
    const best = Math.max(...scores);
    let tied = candidates.filter((_, i) => scores[i] === best);
    // A literal copy outranks those with another indentation.
    if (tied.length > 1) tied = tied.filter(i => removed.every((text, j) => lines[i + j] === text));
    if (tied.length !== 1) return null;
    start = tied[0];
  }
  if (changedElsewhere(ops, start - ops.slice(0, first).length, index)) return null;
  // The context must not contradict the label.
  const sites = candidates.map(i => ({ start: i, end: i + removed.length }));
  if (hunk.bare && !narrowSites(sites, hunk, index).some(site => site.start === start)) return null;
  const shift = indentShift(removed.map((text, j) => [text, lines[start + j]]));
  if (!shift) return null;
  let at = start;
  const rows = ops.map((op, k) => k < first || k > last ? undefined : op.kind === 'add' ? at : at++);
  // Context right beside the edit still counts where it is intact.
  for (let k = first - 1, row = start - 1; k >= 0 && lines[row] === ops[k].text; k--) rows[k] = row--;
  for (let k = last + 1, row = at; k < ops.length && lines[row] === ops[k].text; k++) rows[k] = row++;
  return { rows, shift };
}

/**
 * Place additions beside the file's own context lines. Each anchor is the
 * highest-scoring remaining line in file order. At least half must agree.
 * @returns {Placement | null}
 */
function insertionSite(hunk, index, cursor) {
  const { lines } = index;
  const { ops } = hunk;
  const keys = index.view(trivialKey).lines;
  function align(backwards) {
    const rows = new Array(ops.length).fill(undefined);
    let pending = [];
    let last = backwards ? lines.length : cursor - 1;
    const step = backwards ? -1 : 1;
    let contexts = 0;
    let matched = 0;
    for (let k = backwards ? ops.length - 1 : 0; k >= 0 && k < ops.length; k += step) {
      const { kind, text } = ops[k];
      if (kind === 'add') {
        pending.push(k);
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
      rows[k] = last = best;
      for (const add of pending) rows[add] = last + Number(backwards);
      pending = [];
    }
    if (!matched || matched * 2 < contexts) return null;
    for (const add of pending) rows[add] = last + Number(!backwards);
    return rows;
  }

  const rows = align(false);
  const reverse = rows && align(true);
  if (!reverse || ops.some((op, k) => op.kind === 'add' && rows[k] !== reverse[k])) return null;
  // Context next to the added rows must hold them in place.
  const held = (k, step) => {
    while (ops[k]?.kind === 'add') k += step;
    return (rows[k] ?? reverse[k]) !== undefined;
  };
  if (ops.some((op, k) => op.kind === 'add' && !held(k, -1) && !held(k, 1))) return null;
  const first = ops.findIndex(op => op.kind === 'add');
  if (changedElsewhere(ops, rows[first] - first, index)) return null;
  return { rows, shift: text => text };
}

/** Pair stale context with the file rows beside those already matched. */
function pairStaleContext(ops, rows, index) {
  const keys = index.view(trivialKey).lines;
  const paired = [...rows];
  const old = [...ops.keys()].filter(k => ops[k].kind !== 'add');
  for (const step of [1, -1]) {
    let at, reach = 3;
    for (const k of step > 0 ? old : old.reverse()) {
      if (paired[k] === undefined && at !== undefined && hasText(ops[k].text)) {
        const key = trivialKey(ops[k].text);
        let best, bestScore = IDENT_PAIR_MIN;
        for (let i = at; i >= 0 && i < keys.length && Math.abs(i - at) <= reach; i += step) {
          const score = anchorScore(key, keys[i], bestScore);
          if (score > bestScore) [best, bestScore] = [i, score];
        }
        paired[k] = best;
      }
      if (paired[k] !== undefined) [at, reach] = [paired[k] + step, 3];
      else reach++;
    }
  }
  return paired;
}

/**
 * Translate names in the added rows that the file has renamed since the diff was
 * made. The file rows which hold the old rows are the evidence. Null if it does
 * not settle a name which both the old and the added rows use.
 * @returns {Map<string, string> | null}
 */
function renamedNames(ops, placed, index) {
  const { lines } = index;
  const wordsOf = kind => new Set(ops.filter(op => op.kind === kind).flatMap(op => words(op.text)));
  const added = wordsOf('add'), removed = wordsOf('del'), context = wordsOf('context');
  const unsettled = [...added].filter(word => context.has(word) && !removed.has(word));
  const names = new Map();
  if (!unsettled.length) return names;
  const kept = new Set(), targets = new Map();
  const rows = pairStaleContext(ops, placed, index);
  for (const [k, { kind, text }] of ops.entries()) {
    if (kind === 'add' || rows[k] === undefined) continue;
    const from = words(text), to = words(lines[rows[k]]);
    for (const [i, word] of from.entries()) {
      if (from.length === to.length ? to[i] === word : to.includes(word)) kept.add(word);
      else if (from.length === to.length) targets.set(word, (targets.get(word) ?? new Set()).add(to[i]));
    }
  }
  const at = placed.filter(row => row !== undefined); // In ascending order.
  const nearby = new Set(lines.slice(Math.max(0, at[0] - 40), at.at(-1) + 40).flatMap(words));
  for (const word of unsettled) {
    if (kept.has(word)) continue;
    const found = [...targets.get(word) ?? []];
    // The changed rows ask for this name themselves.
    if (found.length === 1 && removed.has(found[0]) && !added.has(found[0])) continue;
    if (nearby.has(word) && !found.length) continue;
    if (nearby.has(word) || found.length !== 1) return null;
    names.set(word, found[0]);
  }
  return names;
}

/**
 * Last deterministic smartapply step, shared with Python's apply_changes_only.
 * Each hunk must have a unique best deletion site or sufficiently matching
 * insertion context. An unanchored hunk sends the whole file to the model.
 * Throws if the added rows may already be there, since a repair cannot tell either.
 * @param {string} original
 * @param {string} patch
 * @returns {string | null}
 */
export function applyChangesOnly(original, patch) {
  // Fuzzy replay cannot infer which emitted line an EOF marker annotates.
  if (/^\\ No newline at end of file$/m.test(patch)) return null;
  const hunks = parsePatchHunks(patch);
  if (!hunks?.some(hunk => hunk.ops.length)) return null;
  const literalCR = hasLiteralCR(patch);
  const lines = contentLines(original, literalCR);
  const index = new DriftIndex(lines, worthIndexing(hunks));
  const placed = [];
  let cursor = 0;
  for (const hunk of hunks) {
    const { ops } = hunk;
    if (ops.every(op => op.kind === 'context')) continue;
    const site = renamedSite(hunk, index, cursor)
      ?? (ops.some(op => op.kind === 'del') ? replacementSite : insertionSite)(hunk, index, cursor);
    const names = site && renamedNames(ops, site.rows, index);
    if (!names) return null;
    // Keep the file's own rows between the changes, never the stale context.
    const rows = [];
    let start = -1;
    for (const [k, { kind, text }] of ops.entries()) {
      if (kind === 'context') continue;
      if (start < 0) start = cursor = site.rows[k];
      for (; cursor < site.rows[k]; cursor++) rows.push({ kind: 'context', text: lines[cursor] });
      if (kind === 'del') rows.push({ kind, text: lines[cursor++] });
      else {
        const shifted = site.shift(text);
        if (shifted === null) return null;
        rows.push({ kind, text: shifted.replace(WORD, word => names.get(word) ?? word) });
      }
    }
    if (hunk.bare && !narrowSites([{ start, end: cursor }], hunk, index).length) return null;
    const held = site.rows.filter((row, k) => ops[k].kind === 'context' && row !== undefined);
    const from = Math.min(start, held[0] ?? start), to = Math.max(cursor, (held.at(-1) ?? 0) + 1);
    const context = (from, to) => lines.slice(from, to).map(text => ({ kind: 'context', text }));
    refuseRepeated(lines, [...context(from, start), ...rows, ...context(cursor, to)], { start: from, end: to });
    placed.push({ hint: start, ops: rows });
  }
  const text = replayHunks(original, lines, placed, literalCR, hunk => hunk.hint);
  const unterminated = literalCR ? !original.endsWith('\n') : !/[\r\n]$/.test(original);
  return unterminated ? text.replace(literalCR ? /\n$/ : /(?:\r\n|[\r\n])$/, '') : text;
}
