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

use std::collections::BTreeMap;
use std::fmt;

mod blocks;
#[cfg(feature = "http")]
pub mod decisions;
pub mod model;
mod paths;
pub mod sources;
mod unified;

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
    /// More than one location matches an unanchored edit.
    Ambiguous(String),
    /// A deletion does not account for the entire file.
    IncompleteDeletion(String),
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
/// result of earlier edits. The input is never mutated. An empty diff is a no-op.
pub fn apply_diff(diff: &str, files: &Files) -> Result<Files, PatchError> {
    apply(diff, files, Mode::Exact)
}

/// Apply a patch locally, permitting one narrow stale-context repair.
///
/// For a single non-indexed update hunk, an unmatched context may be ignored
/// when a contiguous replacement's old lines match exactly once. No model or
/// filesystem is used. Use [`apply_diff`] to require the full context.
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

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Exact,
    Recover,
    Literal,
}

fn apply(diff: &str, files: &Files, mode: Mode) -> Result<Files, PatchError> {
    let mut updated = files.clone();
    let patch = diff.trim_start_matches(['\n', '\r']);
    if patch.is_empty() {
        return Ok(updated);
    }
    if patch.contains('\0') {
        return Err(PatchError::Invalid("binary input"));
    }
    if ["--- ", "diff --git ", "*** Begin Patch"]
        .iter()
        .any(|s| patch.starts_with(s))
    {
        unified::apply(patch, &mut updated, mode)?;
    } else {
        blocks::apply(patch, &mut updated, mode)?;
    }
    Ok(updated)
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
