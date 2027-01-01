//! In-memory patch application. The local applier performs no I/O.
//!
//! ```
//! use patchling::{apply_diff, Files};
//! let original = Files::from([("name".into(), "Ada\n".into())]);
//! let updated = apply_diff("--- a/name\n+++ b/name\n@@ -1 +1 @@\n-Ada\n+Lin\n", &original)?;
//! assert_eq!(updated["name"], "Lin\n");
//! assert_eq!(original["name"], "Ada\n");
//! # Ok::<(), patchling::PatchError>(())
//! ```

#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::collections::BTreeMap;
use std::fmt;

mod blocks;
#[cfg(feature = "http")]
pub mod decisions;
mod labels;
pub mod model;
mod paths;
pub mod sources;
mod unified;
use unified::anchored::Trace;
pub use unified::anchored::{AnchoredPlan, HunkDecision};

/// A project snapshot with relative, slash-separated filenames and UTF-8 text.
pub type Files = BTreeMap<String, String>;

/// A failed edit. Errors never contain the body of a source file or patch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PatchError {
    /// The patch is malformed or uses an unsupported feature.
    Invalid(&'static str),
    /// The target is not a project-relative path.
    UnsafePath(String),
    /// An update refers to a file absent from the current snapshot.
    MissingFile(String),
    /// A creation would overwrite a populated file.
    AlreadyExists(String),
    /// The old content or insertion point does not match the file.
    NoMatch(String),
    /// More than one location matches, or a header names two existing files.
    Ambiguous(String),
    /// A deletion does not account for the entire file.
    IncompleteDeletion(String),
}

impl PatchError {
    /// A stable code shared with the JavaScript and Python packages. Message
    /// text can change between releases.
    ///
    /// One of `invalid_patch`, `unsafe_path`, `missing_file`, `already_exists`,
    /// `no_match`, `ambiguous` or `incomplete_deletion`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "invalid_patch",
            Self::UnsafePath(_) => "unsafe_path",
            Self::MissingFile(_) => "missing_file",
            Self::AlreadyExists(_) => "already_exists",
            Self::NoMatch(_) => "no_match",
            Self::Ambiguous(_) => "ambiguous",
            Self::IncompleteDeletion(_) => "incomplete_deletion",
        }
    }

    /// The affected file. A malformed patch has none.
    pub fn path(&self) -> Option<&str> {
        match self {
            Self::Invalid(_) => None,
            Self::UnsafePath(path)
            | Self::MissingFile(path)
            | Self::AlreadyExists(path)
            | Self::NoMatch(path)
            | Self::Ambiguous(path)
            | Self::IncompleteDeletion(path) => Some(path),
        }
    }
}

impl fmt::Display for PatchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(reason) => write!(f, "invalid patch: {reason}"),
            Self::UnsafePath(path) => write!(f, "invalid relative path: {path:?}"),
            Self::MissingFile(path) => write!(f, "missing file: {path:?}"),
            Self::AlreadyExists(path) => write!(f, "file already exists: {path:?}"),
            Self::NoMatch(path) => write!(f, "edit does not match {path:?}"),
            Self::Ambiguous(path) => write!(f, "multiple matches in {path:?}"),
            Self::IncompleteDeletion(path) => write!(f, "deletion leaves content in {path:?}"),
        }
    }
}

impl std::error::Error for PatchError {}

/// Apply a unified diff, Begin Patch envelope or path-labelled edit blocks.
///
/// Returns a new project only if every edit succeeds. Repeated sections read the
/// result of earlier edits. The input is never mutated. A whitespace-only diff
/// is a no-op. Malformed input is reported before any mismatch with a file.
pub fn apply_diff(diff: &str, files: &Files) -> Result<Files, PatchError> {
    apply(diff, files, Mode::Exact)
}

/// Apply a patch locally, permitting one narrow stale-context repair.
///
/// For a single non-indexed update hunk, an unmatched context may be ignored
/// when a contiguous replacement's old lines match exactly once. No model or
/// filesystem is used. Use [`apply_diff`] to require the full context. Without
/// a Git index line, a hunk that doubles the `+` on every added row is refused.
///
/// ```
/// use patchling::{apply_diff, smartapply, Files};
/// let files = Files::from([("f".into(), "current\ntarget\n".into())]);
/// let diff = "--- a/f\n+++ b/f\n@@\n stale\n-target\n+replacement\n";
/// assert!(apply_diff(diff, &files).is_err());
/// assert_eq!(smartapply(diff, &files)?["f"], "current\nreplacement\n");
/// # Ok::<(), patchling::PatchError>(())
/// ```
pub fn smartapply(diff: &str, files: &Files) -> Result<Files, PatchError> {
    apply(diff, files, Mode::Recover)
}

/// Apply a proposal using unique, ordered source ranges and exact deletions.
///
/// Recount non-indexed update hunks, retain narrow standalone comment gaps,
/// and skip proven postimages. No provider or filesystem access. Failure
/// leaves the caller's entire snapshot unchanged. JavaScript `applyAnchored`
/// and Python `apply_anchored` share this contract: the same input gives the
/// same files or an error with the same [`code`](PatchError::code).
pub fn apply_anchored(diff: &str, files: &Files) -> Result<Files, PatchError> {
    let mut trace = Trace {
        whole: true,
        ..Default::default()
    };
    Ok(run(diff, files, Mode::Anchored, Some(&mut trace))?.finish())
}

/// Apply a proposal like [`apply_anchored`] and return only the files to write.
///
/// The keys are the paths whose content differs from `files`. `None` is a
/// deletion. This avoids a copy of a large project. Errors are the same.
///
/// ```
/// use patchling::{changes, Files};
/// let files = Files::from([("a".into(), "1\n".into()), ("b".into(), "1\n".into())]);
/// let changed = changes("--- a/a\n+++ b/a\n@@ -1 +1 @@\n-1\n+2\n", &files)?;
/// assert_eq!(changed.len(), 1);
/// assert_eq!(changed["a"].as_deref(), Some("2\n"));
/// # Ok::<(), patchling::PatchError>(())
/// ```
pub fn changes(diff: &str, files: &Files) -> Result<BTreeMap<String, Option<String>>, PatchError> {
    let mut trace = Trace {
        whole: true,
        ..Default::default()
    };
    let mut changed = run(diff, files, Mode::Anchored, Some(&mut trace))?.changed;
    changed.retain(|path, text| files.get(path) != text.as_ref());
    Ok(changed)
}

/// Preview complete files and privately staged hunks without any I/O.
///
/// Invalid patches and operation conflicts fail the whole plan. A local
/// mismatch keeps its original file in `files` and partial text in `staged`.
pub fn plan_anchored(diff: &str, files: &Files) -> Result<AnchoredPlan, PatchError> {
    let mut trace = Trace::default();
    let mut updated = run(diff, files, Mode::Anchored, Some(&mut trace))?;
    let mut staged = Files::new();
    for path in &trace.pending {
        if let Some(Some(text)) = updated.changed.remove(path) {
            staged.insert(path.clone(), text);
        }
    }
    Ok(AnchoredPlan {
        files: updated.finish(),
        staged,
        pending: trace.pending,
        hunks: trace.hunks,
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Exact,
    Recover,
    Anchored,
}

/// One parsed edit. Sections for the same path apply in patch order.
struct Section<'a> {
    path: String,
    edit: Edit<'a>,
}

enum Edit<'a> {
    Unified(unified::Patch<'a>),
    Search(Vec<blocks::Block<'a>>),
    Whole(&'a str),
}

/// The edits so far on top of a borrowed snapshot. `None` is a deletion.
struct Work<'a> {
    base: &'a Files,
    changed: BTreeMap<String, Option<String>>,
}

impl Work<'_> {
    fn get(&self, path: &str) -> Option<&str> {
        match self.changed.get(path) {
            Some(text) => text.as_deref(),
            None => self.base.get(path).map(String::as_str),
        }
    }

    fn insert(&mut self, path: &str, text: String) {
        self.changed.insert(path.to_owned(), Some(text));
    }

    fn remove(&mut self, path: &str) {
        self.changed.insert(path.to_owned(), None);
    }

    // Only a successful patch pays for a copy of the project.
    fn finish(self) -> Files {
        let mut files = self.base.clone();
        for (path, text) in self.changed {
            match text {
                Some(text) => files.insert(path, text),
                None => files.remove(&path),
            };
        }
        files
    }
}

fn apply(diff: &str, files: &Files, mode: Mode) -> Result<Files, PatchError> {
    Ok(run(diff, files, mode, None)?.finish())
}

// Parse everything first, so a malformed later section wins over a mismatch in
// an earlier one. Then finish each path in order of first appearance.
fn run<'a>(
    diff: &str,
    files: &'a Files,
    mode: Mode,
    mut trace: Option<&mut Trace>,
) -> Result<Work<'a>, PatchError> {
    let mut updated = Work {
        base: files,
        changed: BTreeMap::new(),
    };
    let patch = diff.strip_prefix('\u{feff}').unwrap_or(diff);
    if blank(patch) {
        return Ok(updated);
    }
    if patch.contains('\0') {
        return Err(PatchError::Invalid("binary input"));
    }
    let patch = labels::rewrite(patch, files)?;
    let mut groups: Vec<(String, Vec<Edit<'_>>)> = Vec::new();
    let mut index = BTreeMap::new();
    for Section { path, edit } in blocks::parse(&patch, files, mode)? {
        if matches!(&edit, Edit::Search(blocks) if blocks.iter().any(|block| block.writes_diff(&path, files)))
        {
            return Err(PatchError::Invalid("an empty SEARCH block holds a diff"));
        }
        let group = *index.entry(path.clone()).or_insert(groups.len());
        if group == groups.len() {
            groups.push((path, Vec::new()));
        }
        let edits = &mut groups[group].1;
        match (edits.last_mut(), edit) {
            (Some(Edit::Search(blocks)), Edit::Search(more)) => blocks.extend(more),
            (_, edit) => edits.push(edit),
        }
    }
    for (path, edits) in &groups {
        paths::validate(path)?;
        let ambiguous = |edit: &Edit<'_>| matches!(edit, Edit::Unified(patch) if patch.ambiguous);
        if mode == Mode::Anchored && edits.iter().any(ambiguous) {
            return Err(PatchError::Ambiguous(path.clone()));
        }
        if let Some(t) = &mut trace {
            t.begin();
        }
        for edit in edits {
            match edit {
                Edit::Unified(patch) => {
                    unified::apply(patch, path, &mut updated, mode, trace.as_deref_mut())?
                }
                Edit::Search(blocks) => blocks::apply(path, blocks, &mut updated)?,
                Edit::Whole(text) => {
                    let original = updated.get(path).unwrap_or_default();
                    if !original.is_empty() && blocks::elides_file(original, text) {
                        return Err(PatchError::Invalid(
                            "whole-file block leaves out part of the file",
                        ));
                    }
                    updated.insert(path, (*text).to_owned());
                }
            }
        }
        if let Some(error) = trace
            .as_ref()
            .filter(|t| t.whole && t.blocked)
            .and_then(|t| t.mismatch())
        {
            return Err(error);
        }
    }
    Ok(updated)
}

// Syntax uses ASCII whitespace only. Other Unicode spaces are file content.
const SPACE: [char; 6] = [' ', '\t', '\r', '\n', '\x0b', '\x0c'];

fn blank(text: &str) -> bool {
    text.trim_start_matches(SPACE).is_empty()
}

#[derive(Clone, Copy)]
struct Row<'a> {
    text: &'a str,
    end: &'a str,
}

// In an LF-framed Git patch, explicit carriage returns can be file content.
// Otherwise work in logical lines and inherit each changed line's terminator.
fn split(mut text: &str, literal_cr: bool) -> impl Iterator<Item = Row<'_>> {
    // Most files have no carriage return, and one character is faster to find.
    let literal_cr = literal_cr || !text.contains('\r');
    std::iter::from_fn(move || {
        if text.is_empty() {
            return None;
        }
        let found = if literal_cr {
            text.find('\n')
        } else {
            text.bytes().position(|b| matches!(b, b'\r' | b'\n'))
        };
        let (body, rest) = text.split_at(found.unwrap_or(text.len()));
        let length = if rest.starts_with("\r\n") { 2 } else { 1 };
        let (end, remaining) = rest.split_at(length.min(rest.len()));
        text = remaining;
        Some(Row { text: body, end })
    })
}

fn rows(text: &str, literal_cr: bool) -> Vec<Row<'_>> {
    split(text, literal_cr).collect()
}

fn append(output: &mut String, rows: &[Row<'_>]) {
    for row in rows {
        output.push_str(row.text);
        output.push_str(row.end);
    }
}

// Keep the copyable Markdown examples covered by ordinary `cargo test`.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct Readme;

#[cfg(doctest)]
#[doc = include_str!("../MODELS.md")]
struct ModelGuide;
