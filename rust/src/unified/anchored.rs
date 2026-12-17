//! Anchored matching never prefers a closer coordinate over a competing hit.
use super::{Files, Hunk, Invalid, Op, PatchError, Row};
use std::collections::BTreeMap;

/// A local preview. Keep both maps private. Only `hunks` omits the text.
pub struct AnchoredPlan {
    /// New snapshot with complete files only. Incomplete files retain their input.
    pub files: Files,
    /// Partial previews for review. Never install these as completed files.
    pub staged: Files,
    /// Paths still awaiting resolution.
    pub pending: Vec<String>,
    /// Evidence in patch order. Section numbers start at one for each path.
    pub hunks: Vec<HunkDecision>,
}

/// Source rows skipped before a one-based operation in the hunk body.
/// This is diagnostic evidence only. Never copy it into an edit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HunkGap {
    pub source: [usize; 2],
    pub patch_row: usize,
}

/// One update hunk. Ranges use [one-based start, number of rows].
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct HunkDecision {
    pub path: String,
    pub section: usize,
    pub hunk: usize,
    pub ranges: Option<[[usize; 2]; 2]>,
    pub counts: [usize; 2],
    pub candidates: Vec<[usize; 2]>,
    pub status: &'static str,
    pub method: Option<&'static str>,
    pub reason: Option<&'static str>,
    pub source: Option<[usize; 2]>,
    pub staged: Option<[usize; 2]>,
    pub source_line: Option<usize>,
    pub column: Option<usize>,
    pub gaps: Vec<HunkGap>,
    pub gap_ambiguous: bool,
}

#[derive(Default)]
pub(crate) struct Trace {
    sections: BTreeMap<String, usize>,
    pub pending: Vec<String>,
    pub hunks: Vec<HunkDecision>,
}

impl Trace {
    pub(super) fn begin(&mut self, path: &str) -> bool {
        *self.sections.entry(path.to_owned()).or_default() += 1;
        self.pending.iter().any(|p| p == path)
    }
}

pub(super) fn allow_comments(text: &str) -> bool {
    !["\x60", "/*", "*/", "\"\"\"", "'''", "<<", "R\"", "@\""]
        .iter()
        .any(|token| text.contains(token))
        && !text.split(['\r', '\n']).any(|s| {
            s.trim_end().ends_with('\\')
                || (!s.trim_start().starts_with("//")
                    && (s.matches('"').count() % 2 == 1 || s.matches('\'').count() % 2 == 1))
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
    let body = body.trim_end();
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

fn align<'a>(
    ops: &[Op<'a>],
    source: &[Row<'a>],
    start: usize,
    gaps: bool,
    old: usize,
) -> Option<Vec<Op<'a>>> {
    let mut pos = start;
    let mut gap = Vec::new();
    let mut insert = 0;
    for (i, op) in ops.iter().enumerate() {
        if op.kind == '+' {
            continue;
        }
        if gaps
            && gap.is_empty()
            && i > 0
            && ops[i - 1].kind == ' '
            && pos >= start + 2
            && pos + 2 <= start + old
        {
            while source
                .get(pos)
                .is_some_and(|row| row.text != op.text && comment(row.text))
                && gap.len() < 3
            {
                gap.push(Op {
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
    let mut aligned = ops.to_vec();
    if !gap.is_empty() {
        let anchor =
            |op: &Op<'_>| op.kind != '+' && op.text.bytes().any(|b| b.is_ascii_alphanumeric());
        if !ops[..insert].iter().any(anchor) || !ops[insert..].iter().any(anchor) {
            return None;
        }
        aligned.splice(insert..insert, gap);
    }
    Some(aligned)
}

fn select<'a>(
    hunk: &Hunk<'a>,
    source: &[Row<'a>],
    path: &str,
    comments: bool,
    candidates: &mut Vec<[usize; 2]>,
) -> Result<(Hunk<'a>, usize), PatchError> {
    let ops = &hunk.ops;
    let old: Vec<_> = ops.iter().filter(|o| o.kind != '+').collect();
    let new: Vec<_> = ops.iter().filter(|o| o.kind != '-').collect();
    if old.is_empty()
        || [&old, &new]
            .iter()
            .any(|side| side.iter().rev().skip(1).any(|o| o.no_newline))
    {
        return Err(Invalid("unanchored edit or misplaced EOF marker"));
    }
    let bracketed = ops[0].kind == ' ' && ops[ops.len() - 1].kind == ' ';
    let gap = comments && bracketed && old.len() >= 4 && old.iter().any(|op| op.kind == '-');
    let postimage = bracketed
        && !ops[0].text.trim().is_empty()
        && !ops[ops.len() - 1].text.trim().is_empty()
        && (new
            .iter()
            .any(|o| o.kind == '+' && !o.text.trim().is_empty())
            || ops.iter().all(|o| o.kind != '+'))
        && old
            .iter()
            .map(|o| (o.text, o.no_newline))
            .ne(new.iter().map(|o| (o.text, o.no_newline)));
    let mut found = None;
    let mut search = |candidate: &[Op<'a>], gaps: bool, size: usize| -> Result<(), PatchError> {
        let first = candidate
            .iter()
            .find(|o| o.kind != '+')
            .ok_or(Invalid("missing old rows"))?;
        for (start, row) in source.iter().enumerate() {
            if row.text != first.text {
                continue;
            }
            if let Some(ops) = align(candidate, source, start, gaps, size) {
                candidates.push([start + 1, ops.iter().filter(|o| o.kind != '+').count()]);
                if found.is_some() {
                    return Err(PatchError::Ambiguous(path.to_owned()));
                }
                found = Some((
                    Hunk {
                        hint: Some(start),
                        ranges: hunk.ranges,
                        ops,
                    },
                    start,
                ));
            }
        }
        Ok(())
    };
    search(ops, gap, old.len())?;
    if postimage {
        let post: Vec<_> = new
            .iter()
            .map(|op| Op {
                kind: ' ',
                text: op.text,
                no_newline: op.no_newline,
            })
            .collect();
        search(&post, false, new.len())?;
    }
    found.ok_or_else(|| PatchError::NoMatch(path.to_owned()))
}

// A full earliest/latest subsequence comparison proves whether an omitted
// range has unique boundaries. Never turn it into a candidate for replay.
fn explain_gap(d: &mut HunkDecision, hunk: &Hunk<'_>, source: &[Row<'_>], positions: &[usize]) {
    d.reason = Some("unverified_gap");
    d.source_line = None;
    d.column = None;
    let mut end = source.len();
    let old = hunk.ops.iter().enumerate().filter(|(_, op)| op.kind != '+');
    for ((_, op), &start) in old.clone().rev().zip(positions.iter().rev()) {
        if source[start + 1..end].iter().any(|row| row.text == op.text) {
            d.gap_ambiguous = true;
            return;
        }
        end = start;
    }
    for ((row, _), pair) in old.skip(1).zip(positions.windows(2)) {
        let length = pair[1] - pair[0] - 1;
        if length > 0 {
            d.gaps.push(HunkGap {
                source: [pair[0] + 2, length],
                patch_row: row + 1,
            });
        }
    }
    d.source_line = Some(d.gaps[0].source[0]);
    d.column = Some(1);
}

// A diagnostic estimate can never authorize a replacement.
fn explain(d: &mut HunkDecision, hunk: &Hunk<'_>, source: &[Row<'_>]) {
    let old: Vec<_> = hunk.ops.iter().filter(|o| o.kind != '+').collect();
    let mut votes = BTreeMap::new();
    let mut next = Some(0);
    let mut aligned = Vec::new();
    for (i, op) in old.iter().enumerate() {
        let mut positions = source
            .iter()
            .enumerate()
            .filter_map(|(j, row)| (op.text == row.text).then_some(j));
        if let Some(start) = next {
            next = positions.clone().find(|j| *j >= start).map(|j| {
                aligned.push(j);
                j + 1
            });
        }
        if op.text.trim().is_empty() || positions.clone().nth(32).is_some() {
            continue;
        }
        for j in &mut positions {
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
    if next.is_some_and(|end| !aligned.is_empty() && end - aligned[0] > old.len())
        && d.reason != Some("newline_mismatch")
    {
        explain_gap(d, hunk, source, &aligned);
    }
}

pub(super) fn ordered<'a>(
    hunks: &[Hunk<'a>],
    source: &[Row<'a>],
    path: &str,
    comments: bool,
    mut trace: Option<&mut Trace>,
) -> Result<Vec<Hunk<'a>>, PatchError> {
    let mut checked = Vec::new();
    let mut cursor = 0;
    let mut shift = 0isize;
    let blocked = trace
        .as_ref()
        .is_some_and(|t| t.pending.iter().any(|p| p == path));
    let mut pending = false;
    for (i, h) in hunks.iter().enumerate() {
        let mut d = HunkDecision {
            path: path.to_owned(),
            section: trace.as_ref().map_or(1, |t| t.sections[path]),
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
            d.status = "blocked";
            d.reason = Some("prior_section");
        } else {
            let mut replacement = None;
            match select(h, source, path, comments, &mut d.candidates) {
                Ok((aligned, _)) => replacement = Some(aligned),
                Err(PatchError::NoMatch(_)) if trace.is_some() => explain(&mut d, h, source),
                Err(PatchError::Ambiguous(_)) if trace.is_some() => {
                    d.reason = Some("ambiguous_match")
                }
                Err(error) => return Err(error),
            }
            if let &[[line, length]] = d.candidates.as_slice() {
                let start = line - 1;
                if start < cursor {
                    if trace.is_none() {
                        return Err(Invalid("crossed or overlapping hunks"));
                    }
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
                            let extra = length - d.counts[0];
                            d.counts = [length, d.counts[1] + extra];
                            count = d.counts[1];
                            d.status = "matched";
                            d.method = Some(if extra > 0 { "comment_gap" } else { "exact" });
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
        if let Some(t) = &mut trace {
            t.hunks.push(d);
        }
    }
    if let Some(t) = trace.filter(|_| pending && !blocked) {
        t.pending.push(path.to_owned());
    }
    Ok(checked)
}
