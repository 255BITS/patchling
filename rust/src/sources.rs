//! Choose whole source files for a generation request without doing I/O.

use crate::Files;
use std::collections::BTreeSet;
use std::fmt;

/// A local inclusion rule or the result of classifying a single path.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SourceDecision {
    /// Always include this file, for example after an uncertain answer.
    Required,
    /// An explicit policy exclusion. Even a caller pin cannot override it.
    Excluded,
    /// A positive answer ranked by probability. Use zero for an unscored yes.
    Yes(f64),
    /// A negative answer. An explicit pin still includes the file.
    No,
}

/// An invalid selection. Diagnostics never contain project text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectionError {
    ZeroBudget,
    InvalidPath,
    MissingDecision,
    InvalidProbability,
    ExcludedPin,
    RequiredBytes(usize),
    NoFit,
}

impl fmt::Display for SelectionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroBudget => f.write_str("expected a positive byte budget"),
            Self::InvalidPath => f.write_str("unknown path or duplicate decision"),
            Self::MissingDecision => f.write_str("missing a decision for an optional path"),
            Self::InvalidProbability => f.write_str("expected a probability between 0 and 1"),
            Self::ExcludedPin => f.write_str("cannot require a path excluded by policy"),
            Self::RequiredBytes(n) => write!(f, "required files need {n} bytes"),
            Self::NoFit => f.write_str("no relevant file fits"),
        }
    }
}

impl std::error::Error for SelectionError {}

/// Use this snapshot with [`build_environment`](crate::model::build_environment).
/// Apply any resulting edits to the complete original snapshot.
pub struct Selection {
    pub files: Files,
    /// UTF-8 bytes including each file header and one LF per file, as in the Python CLI.
    pub source_bytes: usize,
}

/// Include required files first and fill the remaining budget in decreasing
/// probability order. Ties follow the decision order. Only caller-approved
/// paths listed in `keep` can omit a decision.
///
/// ```
/// use patchling::{Files, sources::{select_sources, SourceDecision}};
/// let project = Files::from([("a".into(), "A".into()), ("b".into(), "B".into())]);
/// let selected = select_sources(&project, &[("a", SourceDecision::Yes(0.9))], &["b"], 19)?;
/// assert_eq!(selected.files.len(), 1);
/// assert_eq!(selected.files["b"], "B");
/// # Ok::<(), patchling::sources::SelectionError>(())
/// ```
pub fn select_sources(
    files: &Files,
    decisions: &[(&str, SourceDecision)],
    keep: &[&str],
    budget_bytes: usize,
) -> Result<Selection, SelectionError> {
    use SelectionError::*;
    if budget_bytes == 0 {
        return Err(ZeroBudget);
    }
    let mut selected: BTreeSet<&str> = keep.iter().copied().collect();
    if selected.iter().any(|path| !files.contains_key(*path)) {
        return Err(InvalidPath);
    }
    let mut seen = BTreeSet::new();
    let mut ranked = Vec::new();
    for &(path, decision) in decisions {
        if !files.contains_key(path) || !seen.insert(path) {
            return Err(InvalidPath);
        }
        match decision {
            SourceDecision::Required => {
                selected.insert(path);
            }
            SourceDecision::Excluded if selected.contains(path) => return Err(ExcludedPin),
            SourceDecision::Yes(p) if !(0.0..=1.0).contains(&p) => return Err(InvalidProbability),
            SourceDecision::Yes(p) if !selected.contains(path) => ranked.push((path, p)),
            _ => {}
        }
    }
    if files
        .keys()
        .any(|k| !seen.contains(k.as_str()) && !selected.contains(k.as_str()))
    {
        return Err(MissingDecision);
    }
    let size = |path: &str| "File: \nContent:\n\n".len() + path.len() + files[path].len();
    let mut used = selected.iter().map(|path| size(path)).sum::<usize>();
    if used > budget_bytes {
        return Err(RequiredBytes(used));
    }
    // All ranks are finite. Stable sort also treats signed zeros as a tie.
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    for &(path, _) in &ranked {
        let bytes = size(path);
        if bytes <= budget_bytes - used {
            selected.insert(path);
            used += bytes;
        }
    }
    if !ranked.is_empty() && selected.is_empty() {
        return Err(NoFit);
    }
    Ok(Selection {
        files: selected
            .into_iter()
            .map(|k| (k.to_owned(), files[k].clone()))
            .collect(),
        source_bytes: used,
    })
}
