/**
 * Stale-diff benchmark: does an edit land right in code that has changed since?
 *
 * Each case takes a file from the recorded corpus, writes a small diff for it, then
 * changes the file the way other work would, or damages the diff. The right
 * result is known, since the script makes both changes itself. Nothing here calls a model.
 * A hunk that smartapply would send to one counts as refused. For applyPartial, one refused hunk
 * makes the whole case refused.
 *
 *   drift      other edits within four rows of the target
 *   rename     a name of the hunk renamed in the whole file, or only near the hunk
 *   part       the same, but a key, a property or a whole string keeps the old name
 *   both       drift and rename together
 *   target     the row to edit has changed, so nothing may be applied
 *   copies     the old rows occur twice, and half of the line numbers name no copy
 *   repeated   an insertion is in the file already, with context on one side or both
 *   cut off    the diff stops inside its last hunk, or in an open fence
 *
 * The exit status is 1 if a mode has more wrong results than its limit below.
 * Lower a limit when a change earns it. Do not raise one without a reason.
 *
 * Usage: node benchmark/stale.js [--cases N] [--seed N] [--show MODE]
 * Limits are checked only with the default cases and seed.
 */

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { applyDiff, applyPartial, smartapplyDetailed } from '../src/index.js';

const LIMITS = {
  applyDiff: { drift: 7, rename: 3, part: 0, both: 4, target: 11, copies: 0, repeated: 2, 'cut off': 25 },
  smartapply: { drift: 14, rename: 6, part: 0, both: 6, target: 71, copies: 0, repeated: 2, 'cut off': 25 },
  applyPartial: { drift: 14, rename: 6, part: 0, both: 6, target: 71, copies: 0, repeated: 2, 'cut off': 25 },
};
const DEFAULTS = { cases: 1500, seed: 1 };

const { values: options } = parseArgs({ options: { cases: { type: 'string' }, seed: { type: 'string' }, show: { type: 'string' } } });
const cases = Number(options.cases ?? DEFAULTS.cases), seed = Number(options.seed ?? DEFAULTS.seed);

const corpus = JSON.parse(readFileSync(new URL('rescued/corpus.json', import.meta.url), 'utf8'));
const files = [...new Set(corpus.flatMap(row => Object.values(row.original)))]
  .map(text => text.replace(/\r\n?/g, '\n').replace(/\n*$/, '').split('\n')).filter(lines => lines.length >= 30);

// Mulberry32, so that the cases are the same everywhere.
let state = seed;
function random() {
  let t = state += 0x6D2B79F5;
  t = Math.imul(t ^ t >>> 15, t | 1);
  t ^= t + Math.imul(t ^ t >>> 7, t | 61);
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}
const below = n => Math.floor(random() * n);
const pick = list => list[below(list.length)];

// How far off line numbers are and how much context models write, as in the recorded patches.
const OFFSETS = [0, 0, 0, 0, -1, -1, 1, 1, -2, 2, -3, 3, 5, 17];
const CONTEXT = [[3, 3], [3, 3], [3, 3], [3, 3], [3, 0], [1, 3], [3, 1], [2, 3], [1, 1], [0, 0]];
const NAME = /[A-Za-z_][A-Za-z0-9_]{2,}/g;
const KEYWORDS = new Set(('const let var function return import export from async await for while else new this self class def None True False '
  + 'null undefined true false throw raise try catch except finally not and with typeof string number object boolean str int dict list bool '
  + 'type default case switch break continue static pub fn use mut impl struct enum match where crate void public private final extends '
  + 'implements interface char unsigned long double float bool include define sizeof super package elif lambda yield pass assert').split(' '));

const text = rows => rows.join('\n') + '\n';
const suffixed = row => row.replace(/([A-Za-z0-9])([^A-Za-z0-9]*)$/, '$1_v2$2');

function changed(row) {
  const names = [...row.matchAll(NAME)];
  if (random() < 0.5 && names.length) {
    const { 0: name, index } = pick(names);
    return row.slice(0, index) + name + 'New' + row.slice(index + name.length);
  }
  return /\d/.test(row) ? row.replace(/\d+/, n => String(Number(n) + 1)) : row + ' extra';
}

function hunk(rows, start) {
  const count = other => rows.filter(row => row[0] !== other).length;
  return [`@@ -${start},${count('+')} +${start},${count('-')} @@`, ...rows];
}
const patch = rows => text(['--- a/f', '+++ b/f', ...rows]);

/** One edit of one row, as the author saw the file. */
function proposal(context = pick(CONTEXT)) {
  for (;;) {
    const old = pick(files), at = below(old.length);
    if (!/[A-Za-z0-9]/.test(old[at])) continue;
    const kind = pick(['replace', 'replace', 'replace', 'insert', 'insert', 'delete']);
    const added = kind === 'delete' ? [] : [suffixed(old[at])];
    const above = old.slice(Math.max(0, at - context[0]), at), below_ = old.slice(at + 1, at + 1 + context[1]);
    const rows = [...above.map(row => ' ' + row), (kind === 'insert' ? ' ' : '-') + old[at],
      ...added.map(row => '+' + row), ...below_.map(row => ' ' + row)];
    const start = Math.max(1, at - above.length + 1 - pick(OFFSETS));
    return { old, at, kind, added, rows, next: below_[0], diff: patch(hunk(rows, start)) };
  }
}

function drift(now) {
  for (let n = 1 + below(3); n--;) {
    const at = now.findIndex(row => row.target) + pick([-4, -3, -2, -1, 1, 2, 3, 4]);
    if (at < 0 || at >= now.length) continue;
    const how = random();
    if (how < 0.5) now[at] = { text: changed(now[at].text) };
    else if (how < 0.75) now.splice(at, 1);
    else now.splice(at, 0, { text: pick(pick(files)) });
  }
}

/** Every right result: an insertion may go anywhere between its two old neighbours. */
function results({ kind, next }, now, added) {
  const rows = now.map(row => row.text), at = now.findIndex(row => row.target);
  const put = (from, to) => text([...rows.slice(0, from), ...added, ...rows.slice(to)]);
  if (kind !== 'insert') return [put(at, at + 1)];
  const end = next === undefined ? -1 : rows.slice(at + 1, at + 7).indexOf(next);
  return Array.from({ length: Math.max(end, 0) + 1 }, (_, i) => put(at + 1 + i, at + 1 + i));
}

const word = name => `(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`;
// A use of a name that a rename can leave alone.
const KEPT = name => new RegExp(`(?<=\\.|->|["'\`])${word(name)}|${word(name)}(?=["'\`]|[ \\t]*:(?!:)|=(?![=>]))`);

function moved(mode) {
  const edit = proposal();
  const now = edit.old.map((row, i) => ({ text: row, target: i === edit.at }));
  let { added, next } = edit;
  if (mode !== 'drift') {
    const shown = edit.rows.filter(row => row[0] !== '+').join('\n');
    let names = [...new Set(shown.match(NAME))].filter(name => !KEYWORDS.has(name));
    if (mode === 'part') names = names.filter(name => KEPT(name).test(shown) && shown.replace(new RegExp(KEPT(name), 'g'), '').match(word(name)));
    if (!names.length) return null;
    const name = pick(names), whole = random() < 0.5;
    const use = new RegExp(mode === 'part' ? `${KEPT(name).source}|(${word(name)})` : `(${word(name)})`, 'g');
    const rename = row => row.replace(use, (found, other) => other ? name + 'New' : found);
    now.forEach((row, i) => { if (whole || Math.abs(i - edit.at) <= 15) row.text = rename(row.text); });
    added = added.map(rename);
    next = next === undefined ? next : rename(next);
  }
  if (mode === 'drift' || mode === 'both') drift(now);
  return { file: text(now.map(row => row.text)), diff: edit.diff, right: results({ ...edit, next }, now, added) };
}

function targetChanged() {
  const edit = proposal();
  if (edit.kind === 'insert') return targetChanged();
  const now = edit.old.map((row, i) => ({ text: row, target: i === edit.at }));
  drift(now);
  const at = now.findIndex(row => row.target);
  now[at].text = changed(now[at].text);
  return { file: text(now.map(row => row.text)), diff: edit.diff, right: [] };
}

function copies() {
  const { old, at, rows } = proposal();
  const side = other => rows.filter(row => row[0] !== other).map(row => row.slice(1));
  const block = side('+'), from = at - rows.findIndex(row => row.slice(1) === old[at]);
  const now = [...old.slice(0, from), ...block, 'between();', ...block, ...old.slice(from + block.length)];
  const [named, others] = [true, false].map(match => [...now.keys()].filter(i => block.every((row, j) => now[i + j] === row) === match));
  if (random() < 0.5) return { file: text(now), diff: patch(hunk(rows, pick(others) + 1)), right: [] };
  const start = pick(named);
  return { file: text(now), diff: patch(hunk(rows, start + 1)), right: [text(now.toSpliced(start, block.length, ...side('-')))] };
}

/** Another function, section or rule between two others. Its blank line lets the hunk fit once more. */
function sectionTwice() {
  const old = pick(files), at = pick([...old.keys()].filter(i => i > 2 && i < old.length - 5 && !old[i].trim()));
  if (at === undefined || [1, 2].some(i => !/[A-Za-z0-9]/.test(old[at + i]))) return null;
  const context = pick([1, 2, 3]), above = old.slice(at - context + 1, at + 1), next = old.slice(at + 1, at + 1 + context);
  const added = [suffixed(old[at + 1]), ...random() < 0.5 ? [suffixed(old[at + 2])] : [], ''];
  const now = [...old.slice(0, at + 1), ...added, ...old.slice(at + 1)].map(row => ({ text: row }));
  // Half of the files have changed since, which hides the result of the hunk.
  const other = pick([at - 1, at + added.length + 2, at + added.length + 3]);
  if (random() < 0.5) now[other].text = changed(now[other].text);
  const rows = [...above.map(row => ' ' + row), ...added.map(row => '+' + row), ...next.map(row => ' ' + row)];
  return { file: text(now.map(row => row.text)), diff: patch(hunk(rows, at - context + 2)), right: [text(now.map(row => row.text))] };
}

function repeated() {
  if (random() < 0.5) return sectionTwice();
  const edit = proposal(pick([[3, 0], [0, 3], [1, 0], [0, 1]]));
  if (edit.kind !== 'insert') return null;
  // The old row is context too. Without context below, it is above the added one.
  const rows = edit.next === undefined ? edit.rows : [...edit.rows.slice(1, 2), ' ' + edit.next];
  const now = [...edit.old.slice(0, edit.at + 1), ...edit.added, ...edit.old.slice(edit.at + 1)];
  return { file: text(now), diff: patch(hunk(rows, pick([edit.at + 1, edit.at + 2]))), right: [text(now)] };
}

function cutOff() {
  const old = pick(files), now = [...old], hunks = [];
  const first = below(Math.floor(old.length / 2) - 8), second = first + 12 + below(Math.max(1, old.length - first - 20));
  for (const at of [first, second]) {
    const removed = 1 + below(3), added = Array.from({ length: 1 + below(4) }, (_, i) => suffixed(old[at + 3] + ' value' + i));
    hunks.push(hunk([...old.slice(at, at + 3).map(row => ' ' + row), ...old.slice(at + 3, at + 3 + removed).map(row => '-' + row),
      ...added.map(row => '+' + row), ...old.slice(at + 3 + removed, at + 6 + removed).map(row => ' ' + row)], at + 1));
    now.splice(at + 3 + now.length - old.length, removed, ...added);
  }
  const last = hunks[1].slice(0, 1 + below(hunks[1].length - 1));
  const diff = patch([...hunks[0], ...last]);
  return { file: text(old), diff: random() < 0.25 ? '```diff\n' + diff : diff, right: [text(now)] };
}

const MODES = { drift: () => moved('drift'), rename: () => moved('rename'), part: () => moved('part'), both: () => moved('both'), target: targetChanged, copies, repeated, 'cut off': cutOff };
const APPLIERS = {
  applyDiff: (map, diff) => { const result = applyDiff(map, diff); return result.changed ? result.files.f : null; },
  async smartapply(map, diff) {
    const result = await smartapplyDetailed(diff, map, { apiKey: 'unused', callLlmForApply: async () => { throw new Error('model'); } }).catch(() => null);
    return result && !result.results.some(row => row.status === 'failed') ? result.files.f : null;
  },
  applyPartial(map, diff) {
    const { files: after, hunks } = applyPartial(diff, map);
    return hunks.some(row => row.status === 'refused') ? null : after.f;
  },
};

const width = 13;
console.log(`${cases} cases for each mode, seed ${seed}\n`);
console.log(['function', 'mode', 'right', 'refused', 'wrong', 'limit'].map(name => name.padEnd(width)).join(''));
const exceeded = [], fixed = cases === DEFAULTS.cases && seed === DEFAULTS.seed;
for (const [mode, make] of Object.entries(MODES)) {
  state = seed;  // A new mode then changes no other.
  const made = Array.from({ length: cases }, () => {
    for (;;) {
      const found = make();
      if (found) return found;
    }
  });
  for (const [name, apply] of Object.entries(APPLIERS)) {
    const count = { right: 0, refused: 0, wrong: 0 };
    for (const { file, diff, right } of made) {
      const got = await apply({ f: file }, diff);
      const grade = got === null ? 'refused' : right.includes(got) ? 'right' : 'wrong';
      count[grade]++;
      if (grade === 'wrong' && options.show === mode) console.log(`--- ${name}\n${diff}--- file\n${file}--- result\n${got}`);
    }
    const limit = LIMITS[name][mode];
    console.log([name, mode, count.right, count.refused, count.wrong, limit].map(cell => String(cell).padEnd(width)).join(''));
    if (fixed && count.wrong > limit) exceeded.push(`${name} in mode "${mode}": ${count.wrong} wrong, limit ${limit}`);
  }
}
if (exceeded.length) {
  console.error(`\nMore wrong edits than before.\n${exceeded.join('\n')}`);
  process.exitCode = 1;
}
