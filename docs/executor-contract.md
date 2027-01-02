# Executor contract

Patchling has one patch executor, written in JavaScript, Python and Rust.
`applyAnchored` and `planAnchored` are the portable API. The same patch and
files give the same result in all three, or an error with the same code. A
[shared fixture](https://github.com/255BITS/patchling/blob/main/test/fixtures/executor-contract.json)
and a [differential test](https://github.com/255BITS/patchling/blob/main/benchmark/README.md#reproduce-the-cross-language-checks)
check this. A damaged patch that neither covers could still differ. Please report it.

The functions shipped in JavaScript 0.3.6 and Python 0.9.9. The error codes, `PatchError` and
the label rules came in JavaScript 0.3.7 and Python 0.9.10. Partial application, and the rules for
a path above a diff, came in JavaScript 0.4.0, Python 0.10.0 and, without partial application, Rust 0.1.1. See the
[changelog](https://github.com/255BITS/patchling/blob/main/CHANGELOG.md).

## Signatures

| | JavaScript | Python | Rust |
| --- | --- | --- | --- |
| Apply | `applyAnchored(diff, files)` | `apply_anchored(diff, files)` | `apply_anchored(diff, &files)` |
| Returns | new object of path to text | new `dict[str, str]` | `Result<Files, PatchError>` |
| Preview | `planAnchored(diff, files)` | `plan_anchored(diff, files)` | `plan_anchored(diff, &files)` |
| Returns | `AnchoredPlan` object | `AnchoredPlan` dataclass | `Result<AnchoredPlan, PatchError>` |
| Refusal | throws `PatchError`, a `SyntaxError` | raises `PatchError`, a `ValueError` | `Err(PatchError)`, an enum |
| Code | `error.code` | `error.code` | `error.code()` |
| File | `error.path` or `null` | `error.path` or `None` | `error.path()` returns `Option<&str>` |

`Files` is `BTreeMap<String, String>`. Wrong argument types, such as reversed
arguments, are a `TypeError` in JavaScript and Python.

Apply a patch, or list the hunks that do not fit:

```js
import { applyAnchored, planAnchored, PatchError } from 'patchling';

function applyOrExplain(diff, files) {
  try {
    return { files: applyAnchored(diff, files) };
  } catch (error) {
    if (!(error instanceof PatchError)) throw error;
    const refusal = { code: error.code, path: error.path, hunks: [] };
    if (error.code === 'no_match' || error.code === 'ambiguous') {
      try {
        refusal.hunks = planAnchored(diff, files).hunks.filter(hunk => hunk.reason);
      } catch (other) {
        // A SEARCH block, or a problem in a later file, refuses the plan too.
        if (!(other instanceof PatchError)) throw other;
      }
    }
    return refusal;
  }
}

const files = { 'app.ini': 'host = a\nport = 80\n' };
const diff = '--- a/app.ini\n+++ b/app.ini\n@@ -1,2 +1,2 @@\n host = a\n-port = 90\n+port = 8080\n';
const { code, hunks } = applyOrExplain(diff, files);
console.log(code, hunks[0].reason, hunks[0].source_line); // no_match deletion_mismatch 2
```

The same function in [Python](https://github.com/255BITS/patchling-py/blob/main/docs/api.md#plan_anchored)
and [Rust](https://github.com/255BITS/patchling/blob/main/rust/README.md#replay-a-saved-hunk-offline).

## Guarantees

- No model, network, process or disk access.
- The input map is never changed. The result is a new map.
- All or nothing. One refused edit refuses the whole patch.
- Refuse rather than guess. Two possible places are an error, never a choice.
- A reply that [stops too early or leaves text out](#incomplete-replies) is refused where that shows.
- A patch of only whitespace changes nothing. Text without any edit is `invalid_patch`.
- `code` is stable. Message text is not.

## Accepted formats

| Format | Rules |
| --- | --- |
| Unified diff | [Git or plain headers](#file-headers). `@@ -a,b +c,d @@` or a bare `@@`, but not one range alone. |
| Envelope | `*** Begin Patch` to `*** End Patch` with `Add File`, `Update File` and `Delete File`. No `Move to`. |
| SEARCH/REPLACE | A [path line](#path-lines), then one or more blocks. An exact match wins. Otherwise a uniform indentation shift and trailing blanks are allowed. An empty SEARCH fills a missing or empty file. |
| Whole file | A [path line](#path-lines), then a code fence. It replaces the file with the text between the fences. [A diff](#a-path-above-a-diff) is never such a text, except for a patch file. |

Text above the first patch header and ordinary text after a complete numbered
hunk are ignored. So are mail signatures. Diff fences are unwrapped. They have to be closed. A patch in a
fence for another language, such as `` ```python ``, is an example, also inside another fence, unless a
[path line](#a-path-above-a-diff) is above it. An edit outside the fences, or two kinds of edit in one reply, is
`invalid_patch`. That includes a hunk above the first file header, and a `-` row above a `+` row beside a fenced diff.
Below a line that names a file, rows that only add or only remove count too, also above the `@@` line of a hunk, but a list does not. In a fence without a path, a `-` row above a `+` row
can be the output of a test. It is an edit only if the file that the text above names has the removed row. So is
a whole file above or below a patch, and a NUL character anywhere. One leading
byte order mark is dropped.

These are `invalid_patch`: renames, copies, binary patches, symbolic links and
submodules. A mode change is ignored.

### Path lines

The path is the whole line directly above the fence or the `<<<<<<< SEARCH`
line, with no blank line between. These need no quoting:

- letters, digits and `_ . / @ + -`
- also `[ ] ( ) $ ~ # = , &` if the line ends in a file extension, as in
  `app/[id]/page.tsx`. The extension is a dot, then ASCII letters and digits with at least
  one letter. The line must not start with `#`, a directory such as `~/` or `$lib/`, or
  one of `file=`, `filename=`, `name=`, `path=`, `src=` and `title=`.

Wrap any other path in backticks, for example `` `my notes.txt` ``. If a model
writes the reply, say so in its prompt.

- A path can also follow the language in the info string, as in `` ```js src/a.js ``.
  A path above the fence must then be the same. Backticks and `=` are not allowed there.
- A SEARCH block directly below a `>>>>>>> REPLACE` line keeps its path. Blank
  lines may come between, but no other text.
- One word is a path. `Example` directly above a fence writes a file with that name.

A fence without a path is an example. It is ignored above the first edit and
below a raw patch or an envelope. Anywhere else it is `invalid_patch`: below a whole file it is
often the rest of that file, cut off by a fence of its own. So is an
example that could be a lost file: one with a SEARCH block, or one whose info string or
nearest nonblank line above looks like a path. These look like a path:

- a line without spaces that contains `/` or ends in a file extension
- a line with spaces that contains `/` and ends in a file extension, as in `### src/a.js`

A line that ends in `:`, starts with `<` or contains `://` never does. Up to
three closing `*` or backticks do not count. **So `my notes.txt` without
backticks and `src/a.js:` are prose, and a fence below them is an example.**

### A path above a diff

Models often name the file in the line above a diff, with or without file headers.

- A fence holds a diff if its language is `diff` or `patch`, or if its text starts with file headers or with `@@`. Comments
  and the lines that Git, Subversion or a mail write above a diff, such as `index 1234567..89abcde` or `Index: a.js`, may come first.
  So may other text if only rows of a diff follow it. With such lines on top, a fence below a path is `invalid_patch` unless its language is
  `diff` or `patch`.
  **Such a text is never written into the file that the line names**, nor by an empty SEARCH block. With file headers, it edits the file in the headers.
- If the line and the headers name different files, the reply is `invalid_patch`. A shorter path agrees with a longer one
  that ends in it, such as `a.js` and `src/a.js`. So does a word without a dot, a slash or backticks, such as `Patch`.
- **A hunk without file headers belongs to the file that the nearest line above it names.** The line can stand above the fence,
  directly above the `@@` or in the info string. These forms count, also with a colon, with bold text or in a heading:
  `` `src/a.js` ``, `src/a.js`, `File: src/a.js`, `In src/a.js:`, `Index: src/a.js`, `*** Update File: src/a.js`, and only one of
  the lines `--- a/src/a.js` and `+++ b/src/a.js`. Blank lines and sentences may follow.
- The map must have that file. If it does not, the reply is `invalid_patch`.
- **So is a reply in which a sentence or a list item between that line and the hunk speaks of another file**, as in ``Now `b.js`:``.
  The last one that speaks of any file counts. Text in closed code fences that hold no edit, such as the output of a command, does not count.
- A line with the name of another file below a complete hunk starts an edit of that file. It is not a row of the hunk.
- Without such a line, a hunk without file headers is `invalid_patch`. In the functions that are not portable, a second diff fence
  without a name continues the file above it, unless the text between them speaks of another file.
- A path that ends in `.diff`, `.patch` or `.rej` can get a diff as its text. Above a `diff` or `patch` fence with
  file headers, the line must then be in backticks. If the headers name
  the patch file itself, they edit it. If the file exists and the fence starts with `@@`, both are possible, and the reply is `invalid_patch`.
- A diff fence below a path that holds no hunk is `invalid_patch`.

### Operations

| Operation | Rules |
| --- | --- |
| Create | Fills a missing or empty file. The same text already there is a no-op. Old rows are `invalid_patch`. A header without a hunk creates an empty file. |
| Delete | The hunks must cover the whole file. Deleting a missing file is a no-op. `*** Delete File`, or `+++ /dev/null` without hunks or a `diff --git` line, deletes **without checking the content**. Below a `diff --git` line a deletion without hunks needs an empty file. |
| Update | The file must be in the map, even for a hunk with only `+` rows. A hunk without `+` or `-` rows is `invalid_patch`. So is a header pair without a hunk, unless a `diff --git` line precedes it. |

Counts in an update hunk [may be wrong](#where-a-hunk-ends), unless the patch looks [cut off](#incomplete-replies). They must be exact
in a deletion and in any section with a Git `index` line that holds hexadecimal hashes.

In a unified diff without an `index` line, an added row that starts with `++`
could be a mistake. It is read literally only if the counts are exact and the
hunk also has an ordinary `+` row. Otherwise it is `invalid_patch`.

Lines match without their endings. A replacement line takes the ending of the
line it replaces. An inserted line takes the ending of the line above it, or of
the first line at the top of the file. A new last line ends with a line break
unless the patch marks it with `\ No newline at end of file`.

If every line of the file ends the same way, the line endings in a patch say nothing. Hunks and rows can have LF or CRLF in
any mixture, and added lines get the ending of the file. There are two exceptions, in which a carriage return in a hunk is data:

- A hunk removes a row and adds the same row with another ending.
- The section has an `index` line, and every old row still ends like the file. Without an old row, the added rows are taken as they are.

If the file has mixed line endings or none, a carriage return in a hunk is data in a section with an `index` line whose lines
end in LF, and in a patch with mixed line endings. The endings must then match too. So is a carriage return that is not at the end of a row.
One at the end of a line above the first hunk is ignored.

### Incomplete replies

A model can reach its output limit in the middle of an edit, or write a comment in place of code.
These are `invalid_patch`:

- A patch in a code fence that is never closed.
- A unified diff outside a fence whose last hunk is cut off. Wrong counts alone do not show that.
  A model that miscounts the context misses the same number of old and new rows. So the last hunk is refused
  only if all of this is true: its last row is a `+` or `-` row, no side has more rows than
  the header says, and the two sides lack a different number of rows. It is also refused if it has no
  `+` or `-` row at all and fewer rows than its header says. A hunk that fills a new or empty file (`-0,0`), a deletion
  and an envelope are exempt. An envelope has its own end.
- A whole-file block for a file with text if one of its lines is a comment that stands for the rest, such as
  `// ... existing code ...`, `# rest of the file unchanged` or `<!-- ... -->`. Such a line starts
  with a comment sign, followed by an ellipsis or by several words that only say that code is left out.
  A bare `...` at the left margin counts too. Further in, it is a statement in Python.
  A line that the file already has does not count.

**A complete patch can look cut off.** One whose last hunk ends in a `+` or `-` row, with a header that
counts one added row too many, has the same numbers as one that lost that row. It is refused too. A closed
fence or an unchanged row below the change avoids that.

**These are not noticed:** a patch cut off in the context below a change or between two hunks, changes lost in equal numbers, a new file cut off,
a last row that lacks its end, and a whole file that leaves text out without saying so.

## Matching

All hunks in one section match against the text before that section. A later
section for the same file reads the earlier result. For each update hunk:

1. Rows match whole lines exactly. Trailing spaces count.
2. The old rows must occur in one place. The line number in the header is not
   evidence, so two copies are `ambiguous` even if the number points at one.
3. Hunks must be in file order and must not overlap.
4. One gap in the context is allowed: up to three standalone `// ` prose comments
   that the patch left out. The comments stay in the file. The hunk needs at least four old rows,
   a deletion, context at both ends and two old rows on each side of the gap.
   [Comment gaps](#comment-gaps) lists the exclusions.
5. A hunk is already satisfied if its whole result occurs in one place between
   nonblank context rows. If the old rows also match somewhere, it is `ambiguous`.
   The old rows can also match inside the result, for example if a hunk only adds lines and
   has context on one side. If the whole result is there and overlaps the place that matches,
   the hunk is `ambiguous`. So is a hunk that only adds lines if those at its start or end are
   already directly above or below that place. It is never seen as satisfied, because the file
   may want the lines twice. **These repeats are not noticed: added lines without any old row,
   a hunk that deletes lines and adds none or only blank ones, blank lines added between blank
   context rows, a result that is only partly there, and a hunk whose label has no
   [indented block](#labels-and-end-of-file) if its old rows also occur once further below.**
6. A hunk without old rows is `invalid_patch`, with two exceptions. An empty file takes it
   below a bare `@@` or an old range of `0,0`. A bare `@@` with `*** End of File` below the hunk appends.
7. An old row marked `\ No newline at end of file` must be the last line of a file without a
   final line break. A hunk with a marked added row must end at the last line. Either marker can
   select the last of several copies, whatever the line number says. A hunk with a marker that
   fits no copy is refused, even if its rows occur once.

8. Blank context rows at the end of a hunk can be past the end of the file. Models copy them from the prompt. They are left out
   if the hunk fits nowhere with them, and the other old rows end exactly at the last line and occur once. Anywhere else, and
   for `+` and `-` rows, they count.

**Missing context is not noticed if the remaining rows fit one place.** Added lines go directly
next to the rows beside them. If a model leaves out a context row there, they land one line off.
Keep context on both sides.

### Labels and End of File

A bare `@@` with several matches can be narrowed. Matches after the previous
hunk are preferred. Then:

1. `*** End of File` after the hunk selects the match that ends at the last line.
2. Otherwise a label counts if it equals exactly one line of the file, ignoring
   surrounding blanks. If more deeply indented lines follow that line, they are
   its block, up to the next nonblank line that is not indented more deeply.
   Blank lines do not end it. A match counts if all its changes are inside the
   block: every deleted row, and every point where rows are added. The end of the
   block is such a point too. Context rows above the first and below the last change
   may lie outside, for example `def b():` below an edit of `def a():`. A match that
   includes the label line itself also counts.
3. A label line without such a block, as in INI or Markdown files, selects the
   only match anywhere below it. The same goes for code with the opening brace
   on its own line below the label, at the same indentation.
4. Several remaining matches are `ambiguous`. If every match is above the label,
   the hunk is refused with `label_mismatch`, even when there is only one. So is
   a hunk whose only match below the label has a change outside the block. Several
   matches below the label and none that counts are `ambiguous`.

Write the label as `@@ class B:` in an envelope and as `@@ @@ class B:` in a
unified diff. The heading after a numbered header, as in `@@ -4 +4 @@ class B:`,
is not used.

## Paths

A path is relative and uses `/`. These are `unsafe_path`, even if the map has that key:

- a leading `/`, a drive prefix such as `C:`, or a backslash
- an empty, `.` or `..` component
- a control character other than tab
- a `.git` or `git~1` component in any case, also with trailing dots or spaces.
  `.github` and `.gitignore` are fine.

The prefixes `a/` and `b/` are removed, also from one header alone. So are Git's
other pairs, in either order: `i/` and `w/`, `c/` and `i/`, `c/` and `w/`, `1/` and `2/`.
Names that still differ are `invalid_patch`.

If both headers say `a/x`, the target is `a/x` when only that file exists, `x`
when only that exists, and `ambiguous` when both do.

## Error codes

| Code | Meaning | What to do |
| --- | --- | --- |
| `invalid_patch` | Malformed, unsupported or without an edit | Ask for a new patch |
| `unsafe_path` | See [Paths](#paths) | Reject the patch |
| `missing_file` | The file to edit is not in the map | Add the file or fix the path |
| `already_exists` | A creation meets different text | Send an update instead |
| `incomplete_deletion` | A deletion does not cover the current file | Rebuild it from the current file |
| `no_match` | The old rows are absent, out of order or contradict the label | Rebuild it from the current file |
| `ambiguous` | Several places or files fit, or an insertion may already be there | Add context rows on both sides or a label |

The whole patch is parsed first, so `invalid_patch` wins over a problem with a
file. Then each file is checked in order of first appearance: path, operation, hunks.

`path` names the file for every code except some `invalid_patch` errors. It is
null if no single file is known: a broken envelope or edit block, two names that
disagree, a hunk above any header, or text without an edit. A bad row, header or
operation inside one file's section names that file. Rust gives no path for any
`invalid_patch`.

For an unresolved hunk, JavaScript and Python also set `reason`, `section` and
`hunk`. Do not rely on them for other errors. A failed SEARCH block has only a code
and a path. Its `reason` is null, and the plan call gives the same error.

Rust errors have no reason. Read it from `plan_anchored`. That call is refused if
a later file has a missing target, an unsafe path or a conflicting operation, and
then Rust cannot give the reason.

## Plans

A plan reports every update hunk instead of stopping at the first mismatch. A
malformed patch, unsafe path, conflicting operation or failed SEARCH block is still an error.

| Field | Content |
| --- | --- |
| `files` | Only complete files are updated. A pending file keeps its input text. |
| `pending` | Paths with an unresolved hunk, in order of first appearance. |
| `staged` | Partial text of each pending path. For review only. Never write it as the result. |
| `hunks` | One record per update hunk of a unified diff or envelope. No source text. |

If `pending` is empty, `files` equals the result of `applyAnchored`.

Each record has the fields below. Numbers start at one and a range is
`[start, row count]`. The names are the same in all three languages. `source`,
`staged`, `source_line` and `column` are missing in JavaScript and Python, and
`None` in Rust, when they do not apply. Python adds digests and lengths.

| Field | Content |
| --- | --- |
| `path`, `section`, `hunk` | Sections are counted per path, hunks per section |
| `ranges` | Old and new range from the header, or null for a bare `@@` |
| `counts` | Actual old and new row counts, including retained comments |
| `candidates` | Matching ranges, with lines that are [already there](#matching), or [estimates](#estimates) if nothing matches. Not a full list. |
| `status` | `matched`, `satisfied` (already applied), `pending`, or `blocked` for the reasons `prior_section` and `overlapping_hunk` |
| `method` | `exact`, `comment_gap`, `trailing_blank` for [rule 8](#matching), `postimage` or null |
| `reason` | Why it is unresolved, or null |
| `source`, `staged` | Verified range in the source, and range in the result or staged text |
| `source_line`, `column` | First difference from the closest place |

| `reason` | Meaning | Code |
| --- | --- | --- |
| `ambiguous_match` | Several places match or are equally close, or the added lines are already there | `ambiguous` |
| `no_anchor` | No nonblank old row helps to locate the hunk | `no_match` |
| `deletion_mismatch` | A deleted row differs from the closest place | `no_match` |
| `context_mismatch` | A context row differs from the closest place | `no_match` |
| `newline_mismatch` | Only the end-of-file marker disagrees | `no_match` |
| `unverified_gap` | The old rows occur in order with other lines between them | `no_match` |
| `label_mismatch` | Every match is above the labelled line, or the only one below it changes rows outside the indented block | `no_match` |
| `overlapping_hunk` | The match starts before the end of an earlier hunk | `no_match` |
| `prior_section` | An earlier section for this path is unresolved | None. The earlier hunk is reported. |
| `malformed_hunk` | The hunk itself is invalid. Only on an error, never in a plan. | `invalid_patch` |

## Functions that are not portable

These differ on purpose. Do not swap one for another without reading this.

| | JavaScript | Python | Rust |
| --- | --- | --- | --- |
| Strict | `applyDiff(files, diff)` | `apply_diff(directory, diff)` | `apply_diff(diff, &files)` |
| Works on | A map | **Files on disk** | A map |
| Returns | `{ changed, files }` | `bool` | `Result<Files, PatchError>` |
| Refusal | `changed: false` | `False` | `Err(PatchError)` |
| Wrong counts | Accepted | Accepted | `invalid_patch` |
| Wrong line number | Only match, else refused | Refused | Only match, else `ambiguous` |
| Smart | `smartapply(diff, files)` | `smartapply(diff, files)` | `smartapply(diff, &files)` |
| Model call | **If no local match**, unless `localOnly` | **If no local match**, unless `local_only` | Never |

- `changed: false` and `False` also mean that nothing had to change. Neither says why.
- The strict functions accept an insertion placed only by its line number and exactly counted `++`
  rows. They skip neither comments nor applied hunks. A numbered hunk that matches at its number is
  accepted even if there are other copies, unless an [end-of-file marker](#matching) contradicts it.
  If the old rows occur more than once and the number names none of these places, the strict functions
  refuse the hunk. `smartapply` then asks the model, or refuses it with the anchored option below.
- An end-of-file marker does not outweigh a line number or a label. If the old rows occur more than once, a
  hunk with a marker is refused unless its line number or label selects the copy at the end of the file.
  Without a line number, a correct marker on the last old or last added row selects that copy, unless the
  label rules it out. In Rust only one on an old row does. In `applyDiff` and `smartapply`, a marker on the last old
  row also selects it if the file lacks a final line break and the line number names no copy.
- A numbered hunk must not go back in the file. If its line number names its own rows above the end of the hunk before it, the
  strict functions and Rust refuse the edit as `ambiguous` instead of taking a later copy. Nor does `smartapply`
  take that copy. It asks the model or refuses, but it accepts two hunks that only share unchanged rows if the order is clear.
- If the old rows occur once, Rust refuses a wrong marker. The others ignore it.
- A marker on the last old row of a file with a final line break is wrong. In JavaScript and Python the
  file then keeps that line break, even if the last added row is marked too. Only a marked pair with
  the same text, such as `-x` and `+x`, still removes it.
- All of them refuse a hunk whose result [may already be there](#matching), as in rule 5, for example an
  insertion with context on only one side that is applied twice. `smartapply` reports it as `ambiguous` and
  makes no request, since a model cannot tell either. **An insertion without any old row is added again.**
  So is an edit whose old rows occur a second time in the file, if they fit there.
- The looser repairs of `smartapply` refuse two more kinds of hunk in the same way. In one, the whole result is in the
  file but the old rows are not. In the other, several inserted rows are already between their context or beside it.
- `smartapply` in JavaScript and Python tries looser local repairs, then sends
  the text to the configured provider, which can cost money. JavaScript calls are async.
  `anchoredContext: true` or `anchored_context=True` tries the anchored rules first.
  An ambiguous hunk is then refused. Other mismatches can still cause a model call.
- A repair may only make the edits of the diff. One deleted line that the file never had is excused
  if the reply is exactly the result of the diff without it. It has to stand between two deleted lines that are
  neighbors in the file, nothing in the file may resemble it, and the rest of its hunk has to fit in
  exactly one place. The cases are in [a third fixture](https://github.com/255BITS/patchling/blob/main/test/fixtures/repair-checks.json).
- `localOnly: true` or `local_only=True` rules out a model call in these functions. What no local step can
  place is refused as `no_match` or `ambiguous`.
- The looser repairs accept stale context and names that the file has changed since. Each use of a name
  counts on its own: `size`, `.size`, `size:`, `size=` and `"size"` can change or stay independently. An added row
  takes a new name only if the old rows at that place show it for that use. If they do not settle the name or
  the place, the model is asked. Its reply must then have the names that are settled.
- The looser repairs refuse a hunk whose context contradicts the place: a quoted row above the edit is in the file once, above the
  place, and its block ends before it. Another quoted row whose block holds the place outweighs that, such as `class A {`. In INI, Markdown and
  other files without indentation there are no blocks. A quoted row that the file does not have says nothing. So
  [an edit of another function](alternatives.md#context-from-another-function) is still possible.
- An insertion next to a row that changed in the file is placed only if the row on its other side is still there.
- The looser repairs never use the line number to choose a place. If it names another place that resembles the old rows,
  the model is asked, since the rows that fit can be a copy.
- With that option, an end-of-file marker on an added row does not select one of several copies. A hunk with one is
  `ambiguous` if its line number does not name that copy. So is one whose marker on an old row contradicts
  the copy at its line number. `applyAnchored` lets the marker decide, as in [rule 7](#matching).
- `smartapply` refuses an edit with old rows for a file that is not in the map as `missing_file`, without a request.
- Without that option, `smartapply` in JavaScript and Python returns the files unchanged for
  a reply without an edit. The portable functions refuse it.
- `applyDiff` and `smartapply` in JavaScript, and both in Python, ignore a code fence without a path
  after a diff fence. The portable functions and Rust refuse such a reply.
- All of them refuse an ignored fence that [looks like a file](#path-lines) if the reply has another edit.
- `applyDiff` and `smartapply` in JavaScript, and `smartapply` in Python, accept an unusual path
  if the map already has that key. Paths into `.git` are always refused.

### Apply what fits

`applyPartial(diff, files, { accept })` in JavaScript and `apply_partial(diff, files, accept=...)` in
Python apply each hunk that fits and report on every one. They never call a model or change the
input map. Both give the same result. A
[second fixture](https://github.com/255BITS/patchling/blob/main/test/fixtures/partial-patches.json)
and the differential test check this.

**Rust does not have this function**, since new features for Rust are paused. `plan_anchored` is the closest.

The result has `files`, `hunks` and `refusedPatch` (`refused_patch` in Python).

- `hunks` has one report for every edit of the reply, in its order, whatever its format. That includes edits
  above the first file header, outside the code fences, without a `@@` line or for a missing file. A creation, a
  deletion and a SEARCH or whole-file block count as one hunk, and so does a file section without one. The list
  is empty only if the reply has no edit at all.
- `refusedPatch` has the refused hunks as a patch for the returned files, with line numbers to match. Each keeps the
  lines that name its file. Hunks that name no file come first, then those without a complete header.
  An edit that was cut off stays cut off. An unreadable reply is returned as it is.
- **Correct a refused hunk before you apply it again.** One that was outside the fences or that an earlier hunk ruled out
  can fit without a correction.
- If the map has only one file, a hunk that names no file belongs to it, unless the hunk only adds lines. A
  [line above the hunk](#a-path-above-a-diff), a sentence above it and the file of the edits above count as a
  name. If that is another file, the hunk is refused as `no_file_header`.
- If the line above and the file headers name different files, the hunks are refused as `unsupported_section`.
- Hunks for a file are matched against its text before the section, and never change the same line. Each section sees the
  result of the one before.
- A hunk that repeats an earlier one of its section is `already_there`. An insertion next to another change is refused
  as `maybe_already_there` if one of them holds all the lines that the other adds.
- A hunk that changes nothing is `already_there` if the file has its lines. Its `line` is null. Otherwise it is refused.

| Field of a report | Content |
| --- | --- |
| `path`, `index` | The file, or null if the reply does not name it. It can be a file that is not in the map. The number of the hunk for this path, from 1. |
| `text` | The hunk as it stands in the reply |
| `status` | `applied`, `already_there` or `refused` |
| `method` | The loosest method that it needed. See below. |
| `line` | Its first line in the returned file, or that of the hunk that it repeats |
| `declared` | The line that its header names, moved along with the edits above it. Null without a number. |
| `offset` | How far below the declared line it fitted. Negative if above. |
| `places` | Every line where it could go |
| `names` | Names rewritten in its added lines, as pairs of old and new |
| `code`, `reason`, `message` | Why it was refused, or null. The message can change. |

| `method` | What differs from the file |
| --- | --- |
| `exact` | Nothing except the line number. Always accepted. |
| `whitespace` | Spaces and tabs |
| `names` | Names that the file has changed since |
| `context` | Unchanged lines. The removed lines are still there, apart from spacing and names. |
| `line_number` | Nothing confirms the place of an insertion except its line number. Accepted only on request. |

`accept` lists the methods to accept besides `exact`. The default is `whitespace`, `names` and `context`. If a hunk
needs another one, its reason is `not_accepted`, and `method` and `places` tell what would have worked.

The places come from the same rules as in `smartapply`, without the model. Some checks are stricter.
An edit block and an insertion that only its line number can place are refused too if their lines may already be there.
So is a file section without a hunk. A byte order mark stays at the start of the file.

The reasons are those of a [plan](#plans), except `prior_section`, and these:

| `reason` | Meaning | Code |
| --- | --- | --- |
| `maybe_already_there` | The added lines may already be in the file | `ambiguous` |
| `ambiguous_path` | The header can name two files of the map | `ambiguous` |
| `unclear_names` | The file may have renamed a name that the added lines use | `no_match` |
| `not_accepted` | It fits only with a method that the caller did not accept | `no_match` |
| `malformed_hunk` | The hunk cannot be read | `invalid_patch` |
| `no_hunk` | No hunk follows the file header | `invalid_patch` |
| `cut_off` | The reply ends before the edit is complete | `invalid_patch` |
| `no_file_header` | No complete header names the file, and the map does not settle it | `invalid_patch` |
| `outside_fence` | The edit is outside the patch or its fences | `invalid_patch` |
| `unsupported_section` | A broken file section, a rename, copy, link or binary patch, or a whole-file block that holds a diff | `invalid_patch` |
| `unreadable_reply` | The reply mixes formats, or has an edit that is incomplete or has no usable form, such as an indented diff | `invalid_patch` |
| `elided_file` | A whole-file block leaves out part of the file | `invalid_patch` |

For `unsafe_path`, `missing_file`, `already_exists` and `incomplete_deletion` the reason is the same as the code.

## Parser details

You need this section to write another implementation, or to find out why a
damaged patch was accepted or refused. Blanks are space, tab, CR, LF, VT and FF.

### File headers

- `--- a/x` above `+++ b/x`. `-- ` above `++ ` also works. So does `a/x` without its
  `--- ` if `+++ b/x` and an `@@` line follow directly.
- Text after a tab is dropped. Trailing blanks are dropped unless a `diff --git` line precedes.
- A name in double quotes uses Git's C escapes. Octal escapes must form valid UTF-8.
- A timestamp at the Unix epoch with a `0,0` range on that side means `/dev/null`.
- `new file mode` in a section makes it a creation, even with an ordinary header
  pair. Above plain headers it is only text.
- Lines between a file header and its first hunk are ignored, including unknown
  ones, except: a row that starts with `+`, `-` or `\`, an indented `@@`,
  `rename from`, `rename to`, `copy from`, `copy to`, `GIT binary patch`,
  `Binary files`, and mode `120000` or `160000`. Those are `invalid_patch`.
- The same words above the first file header are ordinary text and are ignored.
- A `diff --git` section without a hunk may hold only a header pair and lines that start with a mode
  name, `index`, `similarity index` or `dissimilarity index`. Any other nonblank line is `invalid_patch`.
  The functions that are not portable ignore such lines.
- With mixed line endings, up to two carriage returns at the end of an `index` line are ignored.

### Where a hunk ends

For a header with both ranges, read rows and count down:

1. A context row counts for both sides, `-` for the old and `+` for the new side.
   `\` counts for neither.
2. An empty row is blank context if the next nonempty row starts with `+`, `-` or
   a space and does not begin a header pair.
3. In a section without an `index` line, `--- a/X` above `+++ b/X`, or `/dev/null`
   on one side, ends the hunk early if an `@@` line follows. For a deletion the end of the
   patch may follow instead. It does not end the hunk if the target file contains the
   text of the first row read as a deletion, `-- a/X`.
4. The hunk is **complete** when both counts reach zero, or when step 3 ends it.
   A `\` line directly below still belongs to it.
5. Below a complete hunk, `-- ` followed by a version number is a mail signature. It
   and the text up to the next header or `@@` are ignored.
6. Any other unprefixed text below a complete hunk is ignored up to the next header, `@@`,
   `*** ` line or SEARCH line. If one of its lines starts with `+`, `-` or `\`, it is
   not ignored, and the patch is `invalid_patch`. Prose with a `- ` list is an example.
7. Rows with a prefix directly below a complete hunk belong to it, since its counts were too low.

The hunk is not complete if another line appears before the counts reach zero, if a count
becomes negative, or if the header is a bare `@@`. It then runs to the next `@@` or
`diff --git` line, or to a header pair that fits step 3, has an `@@` line below it or an
empty line above it. Empty lines at its end are dropped. Every other line must be a row,
so prose there is `invalid_patch`.

### Comment gaps

Each skipped line is `// `, a letter, then up to 199 letters, digits, spaces or
`. , ! ? ' -`. It ends in `.`, `!` or `?`, or it has a space and no ` - `.
It must not start with a tool word such as `eslint`, `ts`, `go` or `noqa`.
[`src/anchored.js`](https://github.com/255BITS/patchling/blob/main/src/anchored.js)
has the full list at the top.

The row above the gap must be context. The old rows on each side need an ASCII letter or digit.

No gap is allowed in a patch with an `index` line, or in a file that contains any of
these: a backtick, `/*`, `*/`, `"""`, `'''`, `<<`, `R"`, `@"`, a line that ends in a
backslash, or a line with an odd number of `"` or `'` that is not a `//` comment.

### Estimates

`candidates`, `reason`, `source_line` and `column` of an unmatched hunk come from a vote.
Each nonblank old row votes for every start that would put it on an equal line. A row
found on more than 32 lines does not vote. The start with the most votes is the estimate.

- No votes: `no_anchor`. A tie: `ambiguous_match`, with the four lowest starts.
- Otherwise the first differing row gives `source_line`, `column` and the mismatch reason.
- If all old rows occur in order with other lines between them, the reason is
  `unverified_gap` instead, except for `newline_mismatch`.

## Add another implementation

The fixture is
[`test/fixtures/executor-contract.json`](https://github.com/255BITS/patchling/blob/main/test/fixtures/executor-contract.json).
Python keeps an identical copy, and CI compares the bytes. Each row in `cases` has:

| Key | Content |
| --- | --- |
| `id`, `rule` | Name and [rule group](#rule-groups) |
| `original`, `diff` | The two inputs |
| `anchored` | `{ "files": … }`, or `{ "code": …, "path": … }` |
| `strict` | Optional. `{ "files": … }` or `{ "refused": true }` if all three strict functions agree. Leave it out where they differ. |

1. Implement the apply function. For every row, compare the whole file map or
   the code and path. For `invalid_patch` you may leave out the path, as Rust
   does. Check that `original` did not change.
2. Implement the plan. When a row has `files`, `pending` must be empty and
   `plan.files` must equal them. The fixture has no plan records. Step 3 compares them.
3. Print outcomes in the format of
   [`rust/examples/conformance.rs`](https://github.com/255BITS/patchling/blob/main/rust/examples/conformance.rs)
   and add the program to
   [`benchmark/differential.py`](https://github.com/255BITS/patchling/blob/main/benchmark/differential.py).
   It compares files, codes and plan records on generated patches too.

Traps found so far: trim only ASCII blanks, accept only ASCII digits, split
lines only at LF, CR and CRLF, handle a file named `__proto__`, and count
`column` in Unicode code points.

To change a rule, first run the patch through all three to see what happens now.
Then add a row and change all three implementations together.

### Rule groups

`rule` groups the rows for readers. Use the closest group. One test also reads it:
`P14` rows whose `id` starts with `creation-with` are replayed through `smartapply`.

| Group | Rows about |
| --- | --- |
| `baseline` | Ordinary edits in each format |
| `codes` | Which error code or path wins |
| `text` | Line endings and Unicode |
| `P1`, `P13` | Path lines, and fences and SEARCH blocks that inherit a path |
| `P2`, `P3`, `P8` | Wrong counts, text after a hunk, stripped blank rows |
| `P4`, `P5` | Prose, metadata and fences around a patch |
| `P6`, `P12` | Path prefixes, `index` lines |
| `P7`, `P14`, `P15` | Creations, sections without hunks, modes, epoch timestamps |
| `P9`, `P10`, `P11` | ASCII blanks and digits, byte order marks, carriage returns |
| `P16` | Rows that start with `++` |
| `P17` | Replies that are cut off or leave text out |
| `P18` | Lines that name the file of a diff |
| `P19` | Edits beside a patch, which would be lost |
| `P20` | Mixed line endings in a patch for a file with one line ending |
| `M1`, `M2` | End-of-file markers, labels and bare `@@` |
| `M3`, `M4`, `M5` | Line numbers, insertions, comment gaps |
| `M6`, `M7` | Several failures in one file, carriage return as data |
| `M8`, `M9` | Hunks out of order, blank rows past the end of the file |
| `S1`, `S2`, `S3` | Unsafe paths, accepted unusual paths, `.git` |
