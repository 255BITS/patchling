//! Anchored matching never prefers a closer coordinate over a competing hit.
use super::{outer_context, Files, Hunk, Op, PatchError, Source};
use crate::{blank, SPACE};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// A local preview. Keep both maps private. Only `hunks` omits the text.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct AnchoredPlan {
    /// New snapshot with complete files only. Incomplete files retain their input.
    pub files: Files,
    /// Partial previews for review. Never install these as completed files.
    pub staged: Files,
    /// Paths still awaiting resolution, in order of first appearance.
    pub pending: Vec<String>,
    /// Evidence grouped by path in order of first appearance. Section numbers
    /// start at one for each path.
    pub hunks: Vec<HunkDecision>,
}

/// One update hunk. Ranges use [one-based start, number of rows]. The status,
/// method and reason strings match the JavaScript and Python plans.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct HunkDecision {
    /// The target file.
    pub path: String,
    /// The section for this path, starting at one.
    pub section: usize,
    /// The hunk in its section, starting at one.
    pub hunk: usize,
    /// Old and new ranges from the hunk header, if it has numbers.
    pub ranges: Option<[[usize; 2]; 2]>,
    /// Old and new row counts, including comments retained from the file.
    pub counts: [usize; 2],
    /// Matching source ranges. Without a match, the closest estimates. An
    /// ambiguous hunk lists at most two sites before the edit and two after it,
    /// unless it carries a label or an end-of-file marker.
    pub candidates: Vec<[usize; 2]>,
    /// - `matched`: applied to the file or its staged preview.
    /// - `satisfied`: the file already contains the result.
    /// - `pending`: no unique match. See `reason`.
    /// - `blocked`: not attempted, or in conflict with an earlier hunk.
    pub status: &'static str,
    /// How a finished hunk was found: `exact`, `comment_gap` when the old rows
    /// omit standalone comments, `trailing_blank` when blank context rows are past
    /// the end of the file, or `postimage` when already applied.
    pub method: Option<&'static str>,
    /// Why a hunk is unresolved.
    ///
    /// - `ambiguous_match`: several places match, or are equally close.
    /// - `no_anchor`: no nonblank old row helps to locate the hunk.
    /// - `deletion_mismatch`: a deleted row differs from the closest place.
    /// - `context_mismatch`: a context row differs from the closest place.
    /// - `newline_mismatch`: only an end-of-file marker disagrees.
    /// - `unverified_gap`: the old rows occur in order with other lines between.
    /// - `label_mismatch`: every match is above the line which the label names, or
    ///   the only match below it changes rows outside its indented block.
    /// - `overlapping_hunk`: the match starts before the end of an earlier hunk.
    /// - `prior_section`: an earlier section for this path is unresolved.
    pub reason: Option<&'static str>,
    /// The verified source range. Absent for an estimate.
    pub source: Option<[usize; 2]>,
    /// The range in the result, or in the staged preview.
    pub staged: Option<[usize; 2]>,
    /// The first source line that differs from the closest place.
    pub source_line: Option<usize>,
    /// The first differing character on that line, starting at one.
    pub column: Option<usize>,
}

#[derive(Default)]
pub(crate) struct Trace {
    /// Stop after the first path with a mismatch.
    pub whole: bool,
    // Edits seen for the current path, and whether one of them is unresolved.
    pub section: usize,
    pub blocked: bool,
    pub pending: Vec<String>,
    pub hunks: Vec<HunkDecision>,
}

impl Trace {
    pub fn begin(&mut self) {
        self.section = 0;
        self.blocked = false;
    }

    /// The first mismatch as an error, for callers that need every hunk.
    pub fn mismatch(&self) -> Option<PatchError> {
        let hunk = self.hunks.iter().find(|d| d.reason.is_some())?;
        let path = hunk.path.clone();
        Some(match hunk.reason {
            Some("ambiguous_match") => PatchError::Ambiguous(path),
            _ => PatchError::NoMatch(path),
        })
    }
}

/// Whether a hunk may skip comment lines of this file, given as text and rows.
pub(super) fn allow_comments(text: &str, source: &Source<'_>) -> bool {
    source.iter().any(|row| comment(row.text))
        && !["\x60", "/*", "*/", "\"\"\"", "'''", "<<", "R\"", "@\""]
            .iter()
            .any(|token| text.contains(token))
        && !source.iter().any(|row| {
            let odd = |quote: u8| row.text.bytes().filter(|&b| b == quote).count() % 2 == 1;
            row.text.trim_end_matches([' ', '\t']).ends_with('\\')
                || ((odd(b'"') || odd(b'\''))
                    && !row.text.trim_start_matches(SPACE).starts_with("//"))
        })
}

fn comment(line: &str) -> bool {
    let Some(body) = line.trim_start_matches([' ', '\t']).strip_prefix("// ") else {
        return false;
    };
    if !body.starts_with(|c: char| c.is_ascii_alphabetic())
        || body.len() > 200
        || !body
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " .,!?'-".contains(c))
    {
        return false;
    }
    let body = body.trim_end_matches(SPACE);
    if !body.ends_with(['.', '!', '?']) && (!body.contains(' ') || body.contains(" - ")) {
        return false;
    }
    let word = body
        .split(|c: char| !c.is_ascii_alphanumeric())
        .next()
        .unwrap_or_default();
    !matches!(
        word.to_ascii_lowercase().as_str(),
        "go" | "build"
            | "pragma"
            | "region"
            | "endregion"
            | "fmt"
            | "lint"
            | "nolint"
            | "eslint"
            | "prettier"
            | "nolintnextline"
            | "noinspection"
            | "nosonar"
            | "cspell"
            | "swiftlint"
            | "biome"
            | "deno"
            | "clang"
            | "rustfmt"
            | "sourcemappingurl"
            | "sourceurl"
            | "ts"
            | "noqa"
            | "istanbul"
            | "coverage"
            | "c8"
            | "fallthrough"
    )
}

/// One place where a hunk matches. Comments of the file which the hunk omits
/// go before the operation at `insert`.
struct Site<'a> {
    start: usize,
    length: usize,
    insert: usize,
    comments: Vec<Op<'a>>,
}

const MAX_GAP: usize = 3;

fn align<'a>(
    ops: &[Op<'a>],
    source: &Source<'a>,
    start: usize,
    gaps: bool,
    old: usize,
) -> Option<Site<'a>> {
    let mut pos = start;
    let mut comments = Vec::new();
    let mut insert = 0;
    for (i, op) in ops.iter().enumerate() {
        if op.kind == '+' {
            continue;
        }
        if gaps
            && comments.is_empty()
            && i > 0
            && ops[i - 1].kind == ' '
            && pos >= start + 2
            && pos + 2 <= start + old
        {
            while source
                .get(pos)
                .is_some_and(|row| row.text != op.text && comment(row.text))
                && comments.len() < MAX_GAP
            {
                comments.push(Op {
                    kind: ' ',
                    text: source[pos].text,
                    no_newline: false,
                });
                pos += 1;
                insert = i;
            }
        }
        let row = source.get(pos)?;
        if row.text != op.text || (op.no_newline && !row.end.is_empty()) {
            return None;
        }
        pos += 1;
    }
    if pos != source.len() && ops.iter().any(|op| op.no_newline && op.kind != '-') {
        return None;
    }
    if !comments.is_empty() {
        let anchor =
            |op: &Op<'_>| op.kind != '+' && op.text.bytes().any(|b| b.is_ascii_alphanumeric());
        if !ops[..insert].iter().any(anchor) || !ops[insert..].iter().any(anchor) {
            return None;
        }
    }
    Some(Site {
        start,
        length: pos - start,
        insert,
        comments,
    })
}

fn sites<'a>(ops: &[Op<'a>], source: &Source<'a>, gaps: bool, limit: usize) -> Vec<Site<'a>> {
    let old: Vec<_> = ops.iter().filter(|op| op.kind != '+').collect();
    if old.is_empty() {
        return Vec::new();
    }
    source
        .starts(&old, 0, if gaps { MAX_GAP } else { 0 })
        .into_iter()
        .filter_map(|start| align(ops, source, start, gaps, old.len()))
        .take(limit)
        .collect()
}

// The whole result of a hunk can already be there and still hold its old rows.
// So can added rows without context above or below them. Then the match does not
// tell whether the file wants the added rows once more.
pub(super) fn repeated(
    ops: &[Op<'_>],
    source: &Source<'_>,
    [start, length]: [usize; 2],
) -> Option<[usize; 2]> {
    let end = start + length;
    let new: Vec<_> = ops.iter().filter(|op| op.kind != '-').collect();
    if new.iter().any(|op| op.kind == '+' && !blank(op.text)) {
        let first = (start + 1).saturating_sub(new.len());
        let there = source.starts(&new, first, 0).into_iter().find(|&at| {
            // Inside the old rows it says nothing about the file.
            let beyond = at < end && (at < start || at + new.len() > end);
            let mut rows = source[at..].iter().zip(&new);
            beyond && rows.all(|(row, op)| row.text == op.text)
        });
        if let Some(at) = there {
            return Some([at, new.len()]);
        }
    }
    if ops.iter().any(|op| op.kind == '-') {
        return None;
    }
    let above = ops.iter().take_while(|op| op.kind == '+').count();
    let below = ops.iter().rev().take_while(|op| op.kind == '+').count();
    let present = |rows: &[Op<'_>], at: usize| {
        source
            .get(at..at + rows.len())
            .is_some_and(|lines| lines.iter().zip(rows).all(|(row, op)| row.text == op.text))
    };
    let from = start
        .checked_sub(above)
        .filter(|&at| present(&ops[..above], at))
        .unwrap_or(start);
    let end = if present(&ops[ops.len() - below..], end) {
        end + below
    } else {
        end
    };
    (end - from > length).then_some([from, end - from])
}

// None means that the hunk's label rules out every match.
fn select<'a>(
    hunk: &Hunk<'a>,
    source: &Source<'a>,
    path: &str,
    comments: bool,
    cursor: usize,
    candidates: &mut Vec<[usize; 2]>,
) -> Result<Option<Hunk<'a>>, PatchError> {
    let ops = &hunk.ops;
    let old: Vec<_> = ops.iter().filter(|o| o.kind != '+').collect();
    let new: Vec<_> = ops.iter().filter(|o| o.kind != '-').collect();
    let mut before = 1;
    let mut post = Vec::new();
    let mut found = if old.is_empty() {
        vec![Site {
            start: hunk.insertion(source)?,
            length: 0,
            insert: 0,
            comments: Vec::new(),
        }]
    } else {
        // Two sites prove an ambiguity. Without a line number, earlier edits, a
        // label or an end-of-file marker can still pick one of several.
        let evidence = cursor > 0 || hunk.label.is_some() || hunk.eof;
        let limit = if hunk.hint.is_none() && evidence {
            usize::MAX
        } else {
            2
        };
        let bracketed = ops[0].kind == ' ' && ops[ops.len() - 1].kind == ' ';
        let gap = comments && bracketed && old.len() >= 4 && old.iter().any(|op| op.kind == '-');
        let postimage = bracketed
            && !blank(ops[0].text)
            && !blank(ops[ops.len() - 1].text)
            && (new.iter().any(|o| o.kind == '+' && !blank(o.text))
                || ops.iter().all(|o| o.kind != '+'))
            && old
                .iter()
                .map(|o| (o.text, o.no_newline))
                .ne(new.iter().map(|o| (o.text, o.no_newline)));
        let mut found = sites(ops, source, gap, limit);
        before = found.len();
        if postimage {
            post = new
                .iter()
                .map(|op| Op {
                    kind: ' ',
                    text: op.text,
                    no_newline: op.no_newline,
                })
                .collect();
            found.extend(sites(&post, source, false, limit));
        }
        found
    };
    let spans: Vec<_> = found.iter().map(|site| [site.start, site.length]).collect();
    let one_based = |span: [usize; 2]| [span[0] + 1, span[1]];
    let [above, below] = outer_context(ops);
    // In the finished edit, the last added rows count as the point they were added at.
    let last = ops[above..ops.len() - below]
        .iter()
        .rev()
        .take_while(|op| op.kind != ' ')
        .filter(|op| op.kind == '+')
        .count();
    let chosen = hunk.narrow(source, cursor, &spans, |i| {
        let Site {
            start,
            length,
            insert,
            ref comments,
        } = found[i];
        // Skipped comments are context too.
        let skipped = |outer: bool| if outer { comments.len() } else { 0 };
        let from = start + above + skipped(insert <= above);
        let to = start + length - below - skipped(insert > ops.len() - below);
        [from, if i < before { to } else { to - last }]
    });
    let &[only] = &chosen[..] else {
        if found.is_empty() {
            let Some((cut, start)) = hunk.without_blank_end(source) else {
                return Err(PatchError::NoMatch(path.to_owned()));
            };
            let length = source.len() - start;
            let [above, below] = outer_context(&cut.ops);
            let changed = |_| [start + above, source.len() - below];
            if hunk
                .narrow(source, cursor, &[[start, length]], changed)
                .is_empty()
            {
                return Err(PatchError::NoMatch(path.to_owned()));
            }
            candidates.push(one_based([start, length]));
            if let Some(again) = repeated(&cut.ops, source, [start, length]) {
                candidates.push(one_based(again));
                return Err(PatchError::Ambiguous(path.to_owned()));
            }
            return Ok(Some(Hunk {
                hint: Some(start),
                label: None,
                eof: false,
                ..cut
            }));
        }
        if chosen.is_empty() {
            return Ok(None);
        }
        let (before, after): (Vec<usize>, Vec<usize>) =
            chosen.iter().copied().partition(|&i| i < before);
        let shown = before.iter().take(2).chain(after.iter().take(2));
        candidates.extend(shown.map(|&i| one_based(spans[i])));
        return Err(PatchError::Ambiguous(path.to_owned()));
    };
    candidates.push(one_based(spans[only]));
    if only < before && !old.is_empty() {
        if let Some(again) = repeated(ops, source, spans[only]) {
            candidates.push(one_based(again));
            return Err(PatchError::Ambiguous(path.to_owned()));
        }
    }
    let site = found.swap_remove(only);
    let mut ops = if only < before { ops.clone() } else { post };
    ops.splice(site.insert..site.insert, site.comments);
    Ok(Some(Hunk {
        cr: false,
        lone: false,
        marked: false,
        hint: Some(site.start),
        ranges: hunk.ranges,
        label: None,
        eof: false,
        ops,
    }))
}

// A diagnostic estimate can never authorize a replacement.
fn explain(d: &mut HunkDecision, hunk: &Hunk<'_>, source: &Source<'_>) {
    let old: Vec<_> = hunk.ops.iter().filter(|o| o.kind != '+').collect();
    let mut votes = BTreeMap::new();
    let mut next = Some(0);
    let mut gap = false;
    for (i, op) in old.iter().enumerate() {
        let positions = source.positions(op.text);
        if let Some(start) = next {
            let after = positions.partition_point(|&j| j < start);
            next = positions.get(after).map(|&j| {
                gap |= i > 0 && j > start;
                j + 1
            });
        }
        if blank(op.text) || positions.len() > 32 {
            continue;
        }
        for &j in positions.iter() {
            if j >= i && j - i + old.len() <= source.len() {
                *votes.entry(j - i).or_insert(0usize) += 1;
            }
        }
    }
    let best = votes.values().copied().max().unwrap_or_default();
    d.candidates = votes
        .into_iter()
        .filter_map(|(start, score)| (score == best).then_some([start + 1, old.len()]))
        .take(4)
        .collect();
    d.reason = Some(match d.candidates.as_slice() {
        [] => "no_anchor",
        [[line, _]] => {
            let start = line - 1;
            let mut reason = "newline_mismatch";
            for (i, op) in old.iter().enumerate() {
                let actual = source[start + i].text;
                if actual != op.text {
                    d.source_line = Some(start + i + 1);
                    d.column = Some(
                        1 + actual
                            .chars()
                            .zip(op.text.chars())
                            .take_while(|(a, b)| a == b)
                            .count(),
                    );
                    reason = if op.kind == '-' {
                        "deletion_mismatch"
                    } else {
                        "context_mismatch"
                    };
                    break;
                }
            }
            reason
        }
        _ => "ambiguous_match",
    });
    if next.is_some() && gap && d.reason != Some("newline_mismatch") {
        d.reason = Some("unverified_gap");
    }
}

// Every hunk is judged against the same source. The trace records mismatches
// and marks the path as pending. Only malformed hunks fail here.
pub(super) fn ordered<'a>(
    hunks: &[Hunk<'a>],
    source: &Source<'a>,
    path: &str,
    comments: bool,
    trace: &mut Trace,
) -> Result<Vec<Hunk<'a>>, PatchError> {
    let mut checked = Vec::new();
    let mut cursor = 0;
    let mut shift = 0isize;
    let blocked = trace.blocked;
    let mut pending = false;
    for (i, h) in hunks.iter().enumerate() {
        let mut d = HunkDecision {
            path: path.to_owned(),
            section: trace.section,
            hunk: i + 1,
            ranges: h.ranges,
            counts: [
                h.ops.iter().filter(|o| o.kind != '+').count(),
                h.ops.iter().filter(|o| o.kind != '-').count(),
            ],
            status: "pending",
            ..Default::default()
        };
        if blocked {
            // Still malformed, whatever happened before it.
            if d.counts[0] == 0 {
                h.insertion(source)?;
            }
            d.status = "blocked";
            d.reason = Some("prior_section");
        } else {
            let mut replacement = None;
            match select(h, source, path, comments, cursor, &mut d.candidates) {
                Ok(Some(aligned)) => replacement = Some(aligned),
                Ok(None) => d.reason = Some("label_mismatch"),
                Err(PatchError::NoMatch(_)) => explain(&mut d, h, source),
                Err(PatchError::Ambiguous(_)) => d.reason = Some("ambiguous_match"),
                Err(error) => return Err(error),
            }
            if let &[[line, length]] = d.candidates.as_slice() {
                let start = line - 1;
                if start < cursor {
                    d.status = "blocked";
                    d.reason = Some("overlapping_hunk");
                } else {
                    let mut count = length;
                    if let Some(aligned) = replacement {
                        d.source = Some([line, length]);
                        if aligned.ops.iter().all(|o| o.kind == ' ') {
                            d.status = "satisfied";
                            d.method = Some("postimage");
                        } else {
                            let old = d.counts[0];
                            d.counts = [length, d.counts[1] + length - old];
                            count = d.counts[1];
                            d.status = "matched";
                            d.method = Some(match length.cmp(&old) {
                                Ordering::Less => "trailing_blank",
                                Ordering::Equal => "exact",
                                Ordering::Greater => "comment_gap",
                            });
                            checked.push(aligned);
                        }
                    }
                    d.staged = Some([line.saturating_add_signed(shift), count]);
                    shift += count as isize - length as isize;
                }
                cursor = cursor.max(start + length);
            }
        }
        pending |= d.reason.is_some();
        trace.hunks.push(d);
    }
    if pending && !blocked {
        trace.blocked = true;
        trace.pending.push(path.to_owned());
    }
    Ok(checked)
}
