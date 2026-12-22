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
    /// The byte budget is zero.
    ZeroBudget,
    /// A path is not in the project or has two decisions.
    InvalidPath,
    /// An optional file has no decision.
    MissingDecision,
    /// A probability is not between zero and one.
    InvalidProbability,
    /// A pinned path is excluded by policy.
    ExcludedPin,
    /// The required files alone need this many bytes.
    RequiredBytes(usize),
    /// No relevant file fits the budget.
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
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Selection {
    /// The selected files with their complete text.
    pub files: Files,
    /// UTF-8 bytes including each file header and one LF per file, as in the Python CLI.
    pub source_bytes: usize,
}

fn source_bytes(files: &Files, path: &str) -> usize {
    "File: \nContent:\n\n".len() + path.len() + files[path].len()
}

fn required_paths<'a>(
    files: &Files,
    keep: &[&'a str],
    budget_bytes: usize,
) -> Result<BTreeSet<&'a str>, SelectionError> {
    if budget_bytes == 0 {
        return Err(SelectionError::ZeroBudget);
    }
    let selected: BTreeSet<&str> = keep.iter().copied().collect();
    if selected.iter().any(|path| !files.contains_key(*path)) {
        return Err(SelectionError::InvalidPath);
    }
    Ok(selected)
}

/// Classification work for one caller-approved snapshot and source budget.
#[derive(Debug, Clone, PartialEq)]
pub struct FilterPlan<'a> {
    /// Score these paths in order. Each could fit beside the pins.
    pub candidates: Vec<&'a str>,
    /// Pins and over-budget paths. Append one answer for each candidate.
    pub local: Vec<(&'a str, SourceDecision)>,
    /// Space reserved for pins, including headers and newlines.
    pub required_bytes: usize,
}

/// Avoid classifying pins or files that cannot fit beside them. Use only
/// paths already cleared for inclusion. Call [`select_sources`] with the
/// original files, pins and budget after collecting the remaining answers.
///
/// ```
/// use patchling::{Files, sources::{plan_source_filter, select_sources, SourceDecision}};
/// let files = Files::from([
///     ("a".into(), "A".into()), ("b".into(), "B".into()), ("c".into(), "CC".into())
/// ]);
/// let plan = plan_source_filter(&files, &["a"], 38)?;
/// assert_eq!(plan.candidates, ["b"]);
/// let mut answers = plan.local;
/// answers.push(("b", SourceDecision::Yes(0.9)));
/// let result = select_sources(&files, &answers, &["a"], 38)?;
/// assert_eq!(result.source_bytes, 38);
/// # Ok::<(), patchling::sources::SelectionError>(())
/// ```
pub fn plan_source_filter<'a>(
    files: &'a Files,
    keep: &[&str],
    budget_bytes: usize,
) -> Result<FilterPlan<'a>, SelectionError> {
    let pins = required_paths(files, keep, budget_bytes)?;
    let required_bytes = pins.iter().map(|p| source_bytes(files, p)).sum::<usize>();
    if required_bytes > budget_bytes {
        return Err(SelectionError::RequiredBytes(required_bytes));
    }
    let mut candidates = Vec::new();
    let mut local = Vec::new();
    for key in files.keys() {
        let path = key.as_str();
        if pins.contains(path) {
            local.push((path, SourceDecision::Required));
        } else if source_bytes(files, path) > budget_bytes - required_bytes {
            local.push((path, SourceDecision::Excluded));
        } else {
            candidates.push(path);
        }
    }
    Ok(FilterPlan {
        candidates,
        local,
        required_bytes,
    })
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
    let mut selected = required_paths(files, keep, budget_bytes)?;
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
    let mut used = selected
        .iter()
        .map(|path| source_bytes(files, path))
        .sum::<usize>();
    if used > budget_bytes {
        return Err(RequiredBytes(used));
    }
    // All ranks are finite. Stable sort also treats signed zeros as a tie.
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    for &(path, _) in &ranked {
        let bytes = source_bytes(files, path);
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
