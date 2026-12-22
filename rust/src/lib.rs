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
    run(diff, files, Mode::Anchored, Some(&mut trace))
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
        if let Some(text) = updated.remove(path) {
            staged.insert(path.clone(), text);
        }
        if let Some(original) = files.get(path) {
            updated.insert(path.clone(), original.clone());
        }
    }
    Ok(AnchoredPlan {
        files: updated,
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
    Search {
        search: Vec<Row<'a>>,
        replacement: Vec<Row<'a>>,
    },
    Whole(&'a str),
}

fn apply(diff: &str, files: &Files, mode: Mode) -> Result<Files, PatchError> {
    run(diff, files, mode, None)
}

// Parse everything first, so a malformed later section wins over a mismatch in
// an earlier one. Then finish each path in order of first appearance.
fn run(
    diff: &str,
    files: &Files,
    mode: Mode,
    mut trace: Option<&mut Trace>,
) -> Result<Files, PatchError> {
    let mut updated = files.clone();
    let patch = diff.strip_prefix('\u{feff}').unwrap_or(diff);
    if blank(patch) {
        return Ok(updated);
    }
    if patch.contains('\0') {
        return Err(PatchError::Invalid("binary input"));
    }
    let mut groups: Vec<(String, Vec<Edit<'_>>)> = Vec::new();
    let mut index = BTreeMap::new();
    for Section { path, edit } in blocks::parse(patch, files, mode)? {
        let group = *index.entry(path.clone()).or_insert(groups.len());
        if group == groups.len() {
            groups.push((path, Vec::new()));
        }
        groups[group].1.push(edit);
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
                Edit::Search {
                    search,
                    replacement,
                } => blocks::apply(path, search, replacement, &mut updated)?,
                Edit::Whole(text) => {
                    updated.insert(path.clone(), (*text).to_owned());
                }
            }
        }
        if let Some(error) = trace
            .as_ref()
            .filter(|t| t.whole)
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
fn rows(mut text: &str, literal_cr: bool) -> Vec<Row<'_>> {
    let mut result = Vec::new();
    while !text.is_empty() {
        let split = if literal_cr {
            text.find('\n')
        } else {
            text.find(['\r', '\n'])
        };
        let Some(pos) = split else {
            result.push(Row { text, end: "" });
            break;
        };
        let (body, rest) = text.split_at(pos);
        let (end, remaining) = rest.split_at(if rest.starts_with("\r\n") { 2 } else { 1 });
        result.push(Row { text: body, end });
        text = remaining;
    }
    result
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
