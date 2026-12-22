//! The rows of a file, with an index for patches that search it often.
use super::{Hunk, Op};
use crate::{Row, SPACE};
use std::borrow::Cow;
use std::cell::{Cell, OnceCell};
use std::collections::HashMap;

// Index a file after this many scans. Patches with a few hunks never pay for it.
const SCANS: usize = 24;
// Scanning fewer rows than this costs less than an index, however many hunks there are.
const SMALL: usize = 1000;

/// Ascending positions of the rows which the patch mentions.
type Positions<'a> = HashMap<&'a str, Vec<usize>>;

pub(super) struct Source<'a> {
    rows: Vec<Row<'a>>,
    hunks: &'a [Hunk<'a>],
    scans: Cell<usize>,
    texts: OnceCell<Positions<'a>>,
    labels: OnceCell<Positions<'a>>,
}

impl<'a> std::ops::Deref for Source<'a> {
    type Target = [Row<'a>];

    fn deref(&self) -> &Self::Target {
        &self.rows
    }
}

impl<'a> Source<'a> {
    /// Search only for old or new rows and labels of these hunks.
    pub fn new(rows: Vec<Row<'a>>, hunks: &'a [Hunk<'a>]) -> Self {
        Self {
            rows,
            hunks,
            scans: Cell::default(),
            texts: OnceCell::new(),
            labels: OnceCell::new(),
        }
    }

    fn index(
        &self,
        wanted: impl Iterator<Item = &'a str>,
        key: impl Fn(&'a str) -> &'a str,
    ) -> Positions<'a> {
        let mut index: Positions<'a> = wanted.map(|text| (text, Vec::new())).collect();
        for (i, row) in self.rows.iter().enumerate() {
            if let Some(found) = index.get_mut(key(row.text)) {
                found.push(i);
            }
        }
        index
    }

    // Count a scan. False means that an index is due.
    fn scan(&self) -> bool {
        self.scans.set(self.scans.get() + 1);
        self.scans.get() <= SCANS || self.len() < SMALL
    }

    fn indexed(&self, text: &str) -> &[usize] {
        let texts = || self.hunks.iter().flat_map(|h| &h.ops).map(|op| op.text);
        let index = self.texts.get_or_init(|| self.index(texts(), |text| text));
        index.get(text).map_or(&[], Vec::as_slice)
    }

    /// Ascending positions of one row of the patch.
    pub fn positions(&self, text: &str) -> Cow<'_, [usize]> {
        if self.texts.get().is_none() && self.scan() {
            let found = (0..self.len()).filter(|&i| self[i].text == text);
            return Cow::Owned(found.collect());
        }
        Cow::Borrowed(self.indexed(text))
    }

    /// The only row whose trimmed text equals this label.
    pub fn named(&self, label: &str) -> Option<usize> {
        let trimmed = |text: &'a str| text.trim_matches(SPACE);
        if self.scan() {
            let mut named = (0..self.len()).filter(|&i| trimmed(self[i].text) == label);
            return named.next().filter(|_| named.next().is_none());
        }
        let labels = || self.hunks.iter().filter_map(|h| h.label);
        let index = self.labels.get_or_init(|| self.index(labels(), trimmed));
        match index.get(label).map(Vec::as_slice) {
            Some(&[only]) => Some(only),
            _ => None,
        }
    }

    /// Every place from `cursor` on where these rows can start, in ascending
    /// order. The caller compares the rest. A match can hold up to `gap`
    /// further source rows below its first row.
    pub fn starts(&self, old: &[&Op<'_>], cursor: usize, gap: usize) -> Vec<usize> {
        let end = (self.len() + 1).saturating_sub(old.len());
        if self.texts.get().is_none() && self.scan() {
            let first = old[0].text;
            let starts: Vec<_> = (cursor..end).filter(|&i| self[i].text == first).collect();
            // A long hunk with a common first row needs a better anchor.
            if starts.len().saturating_mul(old.len()) <= SCANS * self.len() {
                return starts;
            }
        }
        let rarest = old.iter().map(|op| self.indexed(op.text)).enumerate();
        let Some((offset, hits)) = rarest.min_by_key(|(_, hits)| hits.len()) else {
            return Vec::new();
        };
        let gap = if offset > 0 { gap } else { 0 };
        let mut starts: Vec<_> = hits
            .iter()
            .flat_map(|hit| hit.saturating_sub(offset + gap)..(hit + 1).saturating_sub(offset))
            .filter(|start| (cursor..end).contains(start))
            .collect();
        if gap > 0 {
            starts.sort_unstable();
            starts.dedup();
        }
        starts
    }
}
