//! Find the file of a hunk that has no file header, and edits that no patch holds.
//!
//! Models often name the file in the line above a fence or a hunk. [`rewrite`] turns
//! that line into a file header. Then the parser needs no second rule for it.

use crate::blocks::{
    extension, fence, filename, hides_file, info_target, plain, route, REPLACE, SEARCH,
};
use crate::unified::{self, END_OF_FILE};
use crate::PatchError::{self, Invalid};
use crate::{blank, paths, rows, Files, Row, SPACE};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

const UNCLEAR: &str = "/dev/null";
const DIRECTIVES: [&str; 3] = ["*** Add File:", "*** Delete File:", "*** Update File:"];

fn names_path(text: &str) -> bool {
    let slash = text.contains('/');
    if text.contains([' ', '\t']) {
        slash && extension(text)
    } else {
        slash || extension(text)
    }
}

/// A file that holds a patch can be written as a whole. Anywhere else, diff rows are a mistake.
fn is_patch_file(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, end)| {
        ["diff", "patch", "rej"]
            .iter()
            .any(|name| end.eq_ignore_ascii_case(name))
    })
}

fn is_diff_info(info: &str) -> bool {
    matches!(info.split(SPACE).next(), Some("diff" | "patch"))
}

// The name in a line that only names a file, such as "### `g.js`", "**File: g.js**" or "In g.js:".
fn label(line: &str) -> Option<(&str, bool)> {
    let mut text = line.trim_matches(SPACE);
    loop {
        let rest = text.trim_start_matches('#');
        let hashes = text.len() - rest.len();
        let digits = text.trim_start_matches(|c: char| c.is_ascii_digit());
        let rest = if (1..=6).contains(&hashes) {
            rest
        } else if digits.len() < text.len() && digits.starts_with(['.', ')']) {
            &digits[1..]
        } else if text.starts_with(['>', '*']) {
            &text[1..]
        } else {
            break;
        };
        let next = rest.trim_start_matches([' ', '\t']);
        if next.len() == rest.len() {
            break;
        }
        text = next;
    }
    let text = text.strip_prefix("**").unwrap_or(text);
    keyword(text).and_then(name).or_else(|| name(text))
}

// The text after a word such as "In" or "File:".
fn keyword(text: &str) -> Option<&str> {
    let word = |s: &str| s.bytes().take_while(u8::is_ascii_alphabetic).count();
    let mut rest = text;
    if text
        .get(..4)
        .is_some_and(|s| s.eq_ignore_ascii_case("and "))
    {
        rest = &text[4..];
    }
    let (found, rest) = rest.split_at(word(rest));
    let known = ["in", "file", "filename", "path", "edit", "update", "patch"];
    if !known.iter().any(|name| found.eq_ignore_ascii_case(name)) {
        return None;
    }
    let rest = rest.strip_prefix(':').unwrap_or(rest);
    let rest = rest.strip_prefix("**").unwrap_or(rest);
    let rest = rest.strip_prefix(':').unwrap_or(rest);
    let next = rest.trim_start_matches([' ', '\t']);
    (next.len() < rest.len()).then_some(next)
}

fn name(text: &str) -> Option<(&str, bool)> {
    let text = text.strip_prefix("**").unwrap_or(text);
    let quoted = text.starts_with('`');
    let (name, rest) = if quoted {
        text[1..].split_once('`')?
    } else {
        text.split_at(text.find([' ', '\t', '`', '*', ':']).unwrap_or(text.len()))
    };
    let mut rest = rest.strip_prefix("**").unwrap_or(rest);
    if let Some(note) = rest.trim_start_matches([' ', '\t']).strip_prefix('(') {
        if let Some((inside, after)) = note.split_once(')') {
            if !inside.contains('(') {
                rest = after;
            }
        }
    }
    let rest = rest.strip_prefix([':', ',']).unwrap_or(rest);
    let rest = rest.strip_prefix("**").unwrap_or(rest);
    (rest.is_empty() && !name.is_empty()).then_some((name, quoted))
}

// The file that such a line names.
fn label_name<'a>(line: &'a str, files: &Files) -> Option<&'a str> {
    if line.starts_with(['-', '+', ' ', '\\', '@']) {
        return None;
    }
    let (name, quoted) = label(line)?;
    let name = name.strip_prefix("./").unwrap_or(name);
    let known = files.contains_key(name);
    let odd = name.contains(|c: char| c < ' ')
        || name.contains("://")
        || (!quoted && (name.is_empty() || !name.chars().all(route)));
    (known || (!odd && names_path(name))).then_some(name)
}

fn is_header_line(line: &str) -> bool {
    ["---", "+++", "***"].iter().any(|marker| {
        line.strip_prefix(marker)
            .is_some_and(|rest| rest.starts_with([' ', '\t']))
    })
}

// The file that a line names, although it is no complete header.
fn loose_name(line: &str, files: &Files) -> Option<String> {
    let value = |rest: &str| {
        let name = rest.trim_start_matches([' ', '\t']);
        let end = name.find('\t').unwrap_or(name.len());
        (name.len() < rest.len() && end > 0).then(|| name[..end].trim_end_matches(SPACE).to_owned())
    };
    let directive = DIRECTIVES.iter().chain(&["Index:"]);
    if let Some(name) = directive
        .filter_map(|marker| line.strip_prefix(marker))
        .find_map(value)
    {
        return paths::decode(&name).ok().filter(|name| !name.is_empty());
    }
    let side = line
        .strip_prefix("---")
        .or_else(|| line.strip_prefix("+++"));
    let Some(raw) = side.and_then(value) else {
        return label_name(line, files).map(str::to_owned);
    };
    let name = paths::decode(&raw).ok()?;
    let plain = ["a/", "b/"]
        .iter()
        .find_map(|prefix| name.strip_prefix(prefix))
        .filter(|rest| !rest.is_empty());
    let known = files.contains_key(&name);
    match plain {
        _ if name == UNCLEAR => Some(name),
        Some(plain) if !known || files.contains_key(plain) => Some(plain.to_owned()),
        // "--- old" can also be a removed comment, or a line between two paragraphs.
        _ => (known || names_path(&name)).then_some(name),
    }
}

fn info_name<'a>(info: &'a str, files: &Files) -> Option<&'a str> {
    label_name(info_target(info)?, files)
}

// Whether a sentence above a hunk speaks of another file than `path`, as in "Now `g.js`:".
// Then the hunk may not belong to the file above it, but it is not certain that it
// belongs to the other one.
fn other_file(line: &str, path: Option<&str>, files: &Files) -> bool {
    if line.is_empty() || line.starts_with(['-', '+', ' ', '\\', '@']) {
        return false;
    }
    let ending = |name: &str| {
        let (_, end) = name.rsplit_once('.')?;
        let plain = !end.is_empty() && end.bytes().all(|b| b.is_ascii_alphanumeric());
        plain.then(|| end.to_owned())
    };
    let alike = |word: &str| match path {
        Some(path) => ending(word) == ending(path),
        None => ending(word)
            .is_some_and(|end| end.len() <= 4 && !end.bytes().any(|b| b.is_ascii_uppercase())),
    };
    let mut found = false;
    let mut rest = line;
    while let Some(first) = rest.chars().next() {
        let quoted = rest
            .strip_prefix('`')
            .and_then(|s| s.split_once('`'))
            .filter(|(word, _)| !word.is_empty());
        let word = if let Some((word, after)) = quoted {
            rest = after;
            word
        } else {
            let end = rest
                .find([' ', '\t', '`', '*', '"', '\'', '(', ')', ',', ':', ';'])
                .unwrap_or(rest.len());
            let word = &rest[..end];
            rest = &rest[end.max(first.len_utf8())..];
            word.trim_end_matches(['.', '!', '?'])
        };
        let quoted = line.contains(&format!("`{word}`"));
        let word = word.strip_prefix("./").unwrap_or(word);
        let file = if files.contains_key(word) {
            quoted || names_path(word)
        } else {
            names_path(word)
                && !word.contains("//")
                && (word.contains('/') || (quoted && alike(word)))
        };
        if file && path == Some(word) {
            return false;
        }
        found |= file;
    }
    found
}

fn is_changed(line: &str) -> bool {
    line.starts_with(['-', '+'])
}

// In prose, a row with a - or + can be an item of a list. A removed row above an
// added one is an edit.
fn starts_rows(lines: &[&str], certain: bool) -> bool {
    lines.first().is_some_and(|line| {
        is_changed(line)
            && (certain
                || (line.starts_with('-') && lines.get(1).is_some_and(|s| s.starts_with('+'))))
    })
}

// The number of hunk rows, without blank rows below them.
fn loose_rows(lines: &[&str], files: &Files) -> usize {
    let row = |i: usize| {
        let line = lines[i];
        (line.is_empty()
            || line.starts_with(['-', '+', ' ', '\\'])
            || line.trim_end_matches(SPACE) == END_OF_FILE)
            && !unified::is_pair(&lines[i..])
            && !(is_header_line(line) && loose_name(line, files).is_some())
    };
    let end = (0..lines.len()).find(|&i| !row(i)).unwrap_or(lines.len());
    let filled = lines[..end].iter().rposition(|line| !blank(line));
    filled.map_or(0, |i| i + 1)
}

// Whether text beside the patches holds an edit, in whatever format.
fn holds_edit(lines: &[&str], files: &Files) -> bool {
    if scan(lines, files) {
        return true;
    }
    // A patch can also be indented.
    let indent = lines.iter().find_map(|line| {
        let text = line.trim_start_matches([' ', '\t']);
        let marked = ["@@", "--- ", "diff --git ", "*** Begin Patch", SEARCH];
        let starts = marked.iter().any(|marker| text.starts_with(marker));
        (starts && text.len() < line.len()).then(|| &line[..line.len() - text.len()])
    });
    indent.is_some_and(|indent| {
        let strip = |line: &&'_ str| line.strip_prefix(indent).map(str::to_owned);
        let inner: Vec<_> = lines
            .iter()
            .map(|line| strip(line).unwrap_or_else(|| line.trim_matches(SPACE).to_owned()))
            .collect();
        scan(&inner.iter().map(String::as_str).collect::<Vec<_>>(), files)
    })
}

fn scan(lines: &[&str], files: &Files) -> bool {
    let mut open: Option<&str> = None;
    let mut rows = false; // Rows below this line need no @@ line.
    let mut named = false; // The line above names a file.
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let rest = &lines[i..];
        let hunk = line.trim_start_matches([' ', '\t']).starts_with("@@");
        // A header without a hunk is an edit as well, perhaps a lost one.
        if line == SEARCH || hunk || unified::is_header(rest) {
            return true;
        }
        if DIRECTIVES.iter().any(|marker| line.starts_with(marker)) {
            return true;
        }
        let opened = if open.is_none() { fence(line) } else { None };
        if unified::signature(rest).is_some() {
            rows = false;
        } else if open.is_some_and(|close| line.trim_end_matches(SPACE) == close) {
            open = None;
            rows = false;
        } else if let Some((close, info)) = opened {
            let patch = matches!(info, "diff" | "patch");
            let inner = &rest[1..];
            let end = inner
                .iter()
                .position(|line| line.trim_end_matches(SPACE) == close);
            let inner = &inner[..end.unwrap_or(inner.len())];
            let edits = (0..inner.len()).any(|j| {
                inner[j] == SEARCH || inner[j].starts_with("@@") || unified::starts(&inner[j..])
            });
            // A whole file
            if !patch
                && (end.is_some() || !inner.is_empty())
                && (edits || named || info_name(info, files).is_some())
            {
                return true;
            }
            open = Some(close);
            rows = patch;
        } else if let Some(name) = loose_name(line, files) {
            rows = is_header_line(line);
            named = name != UNCLEAR;
            i += 1;
            continue;
        } else if rows && line.starts_with(['-', '+', ' ']) || starts_rows(rest, false) {
            let end = loose_rows(rest, files).max(1);
            if rest[..end].iter().any(|line| is_changed(line)) {
                return true;
            }
            i += end - 1;
        } else if !blank(line) {
            rows &= open.is_some();
        }
        named &= blank(line);
        i += 1;
    }
    false
}

/// Whether the text of a fence is a diff, so that it cannot be the content of a file. In a
/// fence for diffs any text is.
fn holds_diff(info: &str, inner: &[&str]) -> bool {
    let rows: Vec<_> = inner.iter().copied().filter(|row| !blank(row)).collect();
    let marked = |row: &&str| row.starts_with(['-', '+', ' ', '\\', '@']);
    // A list has markers as well, but with one space.
    let code = |row: &&str| {
        row.strip_prefix('+').is_some_and(|text| {
            let mut chars = text.chars();
            chars.next() != Some(' ') || chars.next().is_none_or(|c| c == ' ')
        })
    };
    !rows.is_empty()
        && (is_diff_info(info)
            || rows.iter().take(2).any(|row| row.starts_with("@@"))
            || unified::starts(&rows)
            || (rows.iter().all(marked)
                && (rows.windows(2).any(|w| starts_rows(w, false))
                    || (rows.iter().any(|row| row.starts_with(' ')) && rows.iter().any(code)))))
}

/// The path that a header pair selects, if it is valid.
fn target(lines: &[&str], files: &Files) -> Option<String> {
    let (old, new) = unified::pair(lines)?;
    let names = (
        paths::header(old, false).ok()?,
        paths::header(new, false).ok()?,
    );
    let found = paths::resolve(names.0.as_deref(), names.1.as_deref(), None, files);
    found.ok().map(|(path, _)| path)
}

// The paths whose header stands below a line that names another file.
fn conflicts(lines: &[&str], files: &Files) -> Vec<String> {
    let mut found = Vec::new();
    let mut above = "";
    let mut compare = |inner: &[&str], info: &str, above: &str| {
        let info = info_target(info).unwrap_or_default();
        let at =
            (0..inner.len()).find(|&j| inner[j].starts_with("@@") || unified::is_pair(&inner[j..]));
        let Some(path) = at.and_then(|j| target(&inner[j..], files)) else {
            return;
        };
        let agrees = |name: &str| {
            let below = |long: &str, short: &str| {
                long.strip_suffix(short)
                    .is_some_and(|rest| rest.is_empty() || rest.ends_with('/'))
            };
            below(&path, name) || below(name, &path)
        };
        let differs = |line: &str| {
            label_name(line, files).is_some_and(|name| {
                let plain = name.strip_prefix("a/").or_else(|| name.strip_prefix("b/"));
                // One word without backticks is often no name, as in "Patch".
                (names_path(name) || line.starts_with('`'))
                    && !is_patch_file(name)
                    && !agrees(name)
                    && !agrees(plain.unwrap_or(name))
            })
        };
        if differs(info) || differs(above) {
            found.push(path);
        }
    };
    let mut i = 0;
    while i < lines.len() {
        if let Some((close, info)) = fence(lines[i]) {
            let start = i + 1;
            i = fence_end(lines, i, close);
            compare(&lines[start..i], info, above);
            above = "";
        } else if unified::starts(&lines[i..]) {
            compare(&lines[i..lines.len().min(i + 16)], "", above);
            above = "";
        } else if !blank(lines[i]) {
            above = lines[i];
        }
        i += 1;
    }
    found
}

fn fence_end(lines: &[&str], start: usize, close: &str) -> usize {
    (start + 1..lines.len())
        .find(|&i| lines[i].trim_end_matches(SPACE) == close)
        .unwrap_or(lines.len())
}

/// A file that a line names. It is UNCLEAR if the line speaks of another file in a sentence.
struct Label {
    name: String,
    /// The line which becomes the header. Without one, it goes above the hunk.
    row: Option<usize>,
    /// The line with the name
    at: usize,
    /// A line of a patch. Unlike a label in prose, it cannot be followed by a list.
    header: bool,
}

struct Reply<'a, 'b> {
    files: &'b Files,
    lines: &'b [&'a str],
    conflicts: Vec<String>,
    eol: &'a str,
    /// Text that goes above a line, or replaces it.
    above: BTreeMap<usize, String>,
    changed: BTreeMap<usize, String>,
    /// Lines that only repeat the name of the current file.
    repeated: Vec<usize>,
}

impl Reply<'_, '_> {
    // Write the header of a hunk.
    fn name(&mut self, label: &Label, hunk: usize) -> Result<(), PatchError> {
        let line = self.lines.get(label.at).copied().unwrap_or_default();
        if line.starts_with("*** Delete File:") {
            return Err(Invalid("unexpected Delete File body"));
        }
        if label.name == UNCLEAR || !self.files.contains_key(&label.name) {
            return Err(Invalid("hunk without a file header"));
        }
        let [old, new] = ["a/", "b/"].map(|prefix| paths::encode(&[prefix, &label.name].concat()));
        let text = format!("--- {old}{eol}+++ {new}{eol}", eol = self.eol);
        match label.row {
            Some(row) => {
                // Nothing between them is an edit.
                let between = (row + 1..hunk).map(|i| (i, String::new()));
                self.changed.extend(between);
                self.changed.insert(row, text);
            }
            None => {
                self.above.insert(hunk, text);
            }
        }
        Ok(())
    }

    // The last line above a hunk that names a file.
    fn label(&self, range: Range<usize>, current: Option<&str>) -> Option<Label> {
        let start = range.start;
        let lines = &self.lines[range];
        let mut last = lines.iter().enumerate().rev();
        let last = last.find_map(|(i, line)| Some((start + i, loose_name(line, self.files)?)));
        let (at, last) = last.map_or((usize::MAX, None), |(at, name)| (at, Some(name)));
        let prose = lines.iter().rev().find(|line| !blank(line));
        let path = last.as_deref().or(current);
        let unclear = prose.is_some_and(|line| other_file(line, path, self.files));
        let name = if unclear {
            Some(UNCLEAR.to_owned())
        } else {
            last
        };
        name.map(|name| Label {
            name,
            row: None,
            at,
            header: false,
        })
    }

    // Find the lines that name the file of a hunk in one patch. Return the file of the last one.
    fn patch(
        &mut self,
        range: Range<usize>,
        mut label: Option<Label>,
        fenced: bool,
        current: Option<&str>,
    ) -> Result<(Option<String>, bool), PatchError> {
        let lines = &self.lines[..range.end];
        if lines[range.clone()]
            .iter()
            .any(|line| unified::is_begin(line))
        {
            return Ok((None, false));
        }
        let files = self.files;
        let sets = RefCell::new(HashMap::new());
        let has = |path: &Option<String>, row: &str| {
            let Some((path, text)) = path.as_ref().and_then(|path| files.get_key_value(path))
            else {
                return false;
            };
            let mut sets = sets.borrow_mut();
            let rows = sets.entry(path.as_str());
            rows.or_insert_with(|| text.split(['\r', '\n']).collect::<HashSet<_>>())
                .contains(row)
        };
        let mut path: Option<String> = None;
        let mut stray: Option<Label> = None;
        // Whether the first hunk continues the file of an earlier fence
        let mut continued = false;
        let mut last_name = None; // The last line with a name
        let mut labelled = false; // A line other than a complete header names the file.
                                  // Hunks of this section, and rows that can still belong to the last one or need none.
        let (mut hunks, mut in_hunk, mut in_rows) = (false, false, false);
        let mut i = range.start;
        while i < lines.len() {
            let rest = &lines[i..];
            let line = unified::head(rest[0]);
            let pair = unified::is_pair(rest);
            let next = rest.get(2..).map_or(&[][..], unified::skip_blank);
            let begins = next.first().is_some_and(|line| line.starts_with("@@"));
            // The parser only learns from a complete header that such rows can be a hunk.
            if in_hunk
                && labelled
                && !begins
                && unified::names_one_path(rest)
                && !unified::is_path_pair(rest)
                && !has(&path, &line[1..])
            {
                return Err(Invalid("update without hunks"));
            }
            if unified::git_names(rest).is_some()
                || (pair && (!in_hunk || begins || unified::is_path_pair(rest)))
            {
                path = if pair {
                    target(rest, self.files).or(path)
                } else {
                    unified::git_names(rest)
                        .and_then(|names| paths::git(names).ok())
                        .map(|names| names.path)
                };
                if path
                    .as_ref()
                    .is_some_and(|path| self.conflicts.contains(path))
                {
                    return Err(Invalid("a line above a file header names another file"));
                }
                (label, stray) = (None, None);
                (hunks, in_hunk, in_rows, labelled) = (false, false, false, false);
                i += if pair { 2 } else { 1 };
                continue;
            }
            if line.starts_with("@@") {
                let name = stray
                    .take()
                    .or_else(|| label.take().filter(|_| path.is_none()));
                if let Some(name) = name {
                    labelled = true;
                    if path.is_none() && !hunks && current == Some(name.name.as_str()) {
                        continued = true;
                        self.repeated.extend(name.row);
                    } else {
                        self.name(&name, i)?;
                    }
                    path = Some(name.name);
                } else if path.is_none() {
                    return Err(Invalid("hunk without a file header"));
                }
                let end = unified::counted(rest, |rest| {
                    unified::names_one_path(rest) && !has(&path, &unified::head(rest[0])[1..])
                });
                (hunks, in_hunk) = (true, end.is_none());
                i += end.unwrap_or(1);
                continue;
            }
            let at = i;
            i += 1;
            let current = path
                .as_deref()
                .or(label.as_ref().map(|label| label.name.as_str()));
            let header = label.as_ref().is_some_and(|label| label.header);
            if let Some((close, info)) = fence(line).filter(|_| !fenced) {
                let end = fence_end(lines, at, close);
                let above = lines[range.start..at].iter().rposition(|line| !blank(line));
                let named = above.is_some_and(|above| last_name == Some(range.start + above));
                let inner = &lines[i..end.max(i)];
                let edits = (0..inner.len()).any(|j| {
                    inner[j] == SEARCH || inner[j].starts_with("@@") || unified::starts(&inner[j..])
                });
                if !matches!(info, "diff" | "patch") && !edits {
                    if end > i && (named || info_name(info, self.files).is_some()) {
                        return Err(Invalid("mixed diff and whole-file blocks"));
                    }
                    // A code example
                    i = lines.len().min(end + 1);
                    continue;
                }
                if hunks && labelled && matches!(info, "diff" | "patch") {
                    return Err(Invalid("mixed diff and fenced hunk"));
                }
                // The fence says nothing more than that.
                for row in [at, end] {
                    if row < lines.len() {
                        self.repeated.push(row);
                    }
                }
            }
            if hunks || in_rows || path.is_none() {
                let held = |row: &str| (in_hunk || in_rows) && has(&path, row);
                let name = loose_name(line, self.files)
                    .or_else(|| info_name(fence(line)?.1, self.files).map(str::to_owned))
                    .filter(|_| !held(line.strip_prefix(['-', '+']).unwrap_or(line)));
                if let Some(name) = name {
                    last_name = Some(at);
                    let file = line.starts_with("*** Add") || line.starts_with("*** Delete");
                    if current == Some(name.as_str()) && !file {
                        self.repeated.push(at);
                        stray = None;
                        continue;
                    }
                    let found = Label {
                        name,
                        row: Some(at),
                        at,
                        header: is_header_line(line),
                    };
                    if path.is_none() && !hunks {
                        label = Some(found);
                    } else {
                        stray = Some(found);
                    }
                    continue;
                }
                if path.is_none() && !hunks && is_changed(line) && (fenced || header) {
                    return Err(Invalid("rows without a hunk header"));
                }
                let unclear = stray.as_ref().is_some_and(|stray| stray.name == UNCLEAR);
                if current.is_some() && !held(line) && other_file(line, current, self.files) {
                    stray = Some(Label {
                        name: UNCLEAR.to_owned(),
                        row: Some(at),
                        at,
                        header: false,
                    });
                } else if unclear && !blank(line) && fence(line).is_none() {
                    stray = None;
                } else if let Some(name) = stray.as_ref().filter(|_| !unclear) {
                    let row = line.starts_with(['-', '+', ' ']);
                    let end = (0..rest.len())
                        .find(|&i| rest[i].starts_with("@@") || unified::is_header(&rest[i..]));
                    let below = &rest[..end.unwrap_or(rest.len())];
                    let changes = row && below.iter().any(|line| is_changed(line));
                    if (name.header && changes) || (!name.header && starts_rows(rest, fenced)) {
                        // Rows of another file without a hunk header
                        return Err(Invalid("rows without a hunk header"));
                    }
                    if !name.header && (in_hunk || in_rows) && (row || line.starts_with('\\')) {
                        // The rows of the same hunk show that the label is a row that lost its marker.
                        let list = is_changed(line)
                            && line[1..].starts_with(' ')
                            && !line[2..].starts_with(' ');
                        if !list {
                            stray = None;
                        }
                    }
                }
            }
            in_rows |= path.is_some() && !hunks && is_changed(line);
        }
        // A lone header below the last hunk names no edit.
        if let Some(stray) = stray.filter(|stray| stray.header && hunks && !in_hunk) {
            self.repeated.push(stray.at);
        }
        Ok((path, continued))
    }
}

/// Turn each line that names the file of a hunk into a file header. Refuse a reply with an
/// edit beside its patches, which would be lost, and one whose lines name different files.
pub fn rewrite<'a>(text: &'a str, files: &Files) -> Result<Cow<'a, str>, PatchError> {
    // With mixed line endings, an extra carriage return can stand at the end of a line.
    let source = if text.contains('\n') {
        let row = |line: &'a str| {
            let text = line.trim_end_matches(['\r', '\n']);
            let end = &line[text.len()..];
            Row { text, end }
        };
        text.split_inclusive('\n').map(row).collect()
    } else {
        rows(text, false)
    };
    let lines: Vec<_> = source.iter().map(|row| row.text).collect();
    let mut reply = Reply {
        files,
        lines: &lines,
        conflicts: conflicts(&lines, files),
        eol: source.first().map_or("\n", |row| row.end),
        above: BTreeMap::new(),
        changed: BTreeMap::new(),
        repeated: Vec::new(),
    };
    let mut beside = Vec::new();
    let mut used = Vec::new(); // Lines whose name went to a hunk
    let mut start = 0;
    // The parser reads such a reply as one patch without fences.
    let first = text.trim_start_matches(SPACE);
    let raw = ["diff --git ", "a/", "@@", "--- ", "--\t", "-- "]
        .iter()
        .any(|marker| first.starts_with(marker));
    let mut current: Option<String> = None;
    let mut close_of_run = "";
    let mut edits = false;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if unified::starts(&lines[i..]) || line.starts_with("@@") {
            // A raw patch. Everything below belongs to it.
            let below = &lines[i + 1..];
            if unified::hides_edit(below, |line| fence(line).is_some()) || hides_file(below) {
                return Err(Invalid("mixed edit formats"));
            }
            beside.push(start..i);
            let label = reply.label(start..i, None);
            used.extend(label.as_ref().map(|label| label.at));
            reply.patch(i..lines.len(), label, false, None)?;
            (start, edits) = (lines.len(), true);
            break;
        }
        if line == SEARCH {
            let end = lines[i..].iter().position(|line| *line == REPLACE);
            beside.push(start..i);
            start = end.map_or(lines.len(), |end| i + end + 1);
            (i, edits) = (start, true);
            continue;
        }
        let Some((close, info)) = fence(line) else {
            i += 1;
            continue;
        };
        let end = fence_end(&lines, i, close);
        let inner = &lines[i + 1..end];
        let filled = inner.iter().position(|line| !blank(line)).unwrap_or(0);
        let first = &inner[filled..];
        let above = i.checked_sub(1).map_or("", |j| lines[j]);
        let label = filename(above);
        let in_info = info_target(info)
            .filter(|name| !name.contains('='))
            .and_then(filename);
        let path = in_info.or(label);
        let quoted = label.is_some() && above.starts_with('`');
        let begins = |j: usize| unified::starts(&inner[j..]);
        let hunk = |j: usize| inner[j].starts_with("@@");
        let any = (0..inner.len()).any(|j| begins(j) || hunk(j));
        let diff = if is_diff_info(info) {
            any
        } else {
            first
                .first()
                .is_some_and(|line| line.starts_with("@@") || unified::starts(first))
        };
        // Only a path of a patch file can ask for a diff as the content of the file.
        let edited = |path: &str| {
            let pair = (0..inner.len()).find_map(|j| unified::pair(&inner[j..]));
            let side = |name: &str| {
                let name = name
                    .split('\t')
                    .next()
                    .unwrap_or(name)
                    .trim_end_matches(SPACE);
                let plain = name.strip_prefix("a/").or_else(|| name.strip_prefix("b/"));
                plain.unwrap_or(name) == path
            };
            pair.is_some_and(|(old, new)| side(old) || side(new))
        };
        let labelled = diff && path.is_some_and(|path| !is_patch_file(path) || edited(path));
        let named = matches!(info, "diff" | "patch") && !quoted;
        let bare = info.is_empty() && !quoted && !plain(above);
        if labelled || (named && any) || (bare && (0..inner.len()).any(begins)) {
            if labelled && label.is_some() && in_info.is_some() && label != in_info {
                return Err(Invalid("conflicting filenames"));
            }
            let named = first.is_empty()
                || unified::is_header(first)
                || unified::is_begin(first[0])
                || loose_name(first[0], files).is_some();
            let label = if named {
                None
            } else if let Some(name) = info_name(info, files) {
                Some(Label {
                    name: name.to_owned(),
                    row: None,
                    at: usize::MAX,
                    header: false,
                })
            } else {
                reply.label(start..i, current.as_deref())
            };
            let top = lines.iter().position(|line| !blank(line));
            if raw && label.as_ref().is_some_and(|label| Some(label.at) != top) {
                return Err(Invalid("mixed diff and fenced hunk"));
            }
            used.extend(label.as_ref().map(|label| label.at));
            let (path, continued) = reply.patch(i + 1..end, label, true, current.as_deref())?;
            if path.is_some() {
                current = path;
            }
            if continued && start > 0 {
                // One section in one fence, so that the hunks stay in the order of the file.
                for row in start - 1..=i {
                    reply.changed.insert(row, String::new());
                }
                if end < lines.len() {
                    reply
                        .changed
                        .insert(end, [close_of_run, source[end].end].concat());
                }
            } else if labelled {
                // The patch tells the path now. The line above would ask for a whole file.
                let eol = |j: usize| source[j].end;
                reply.changed.insert(i, [close, "diff", eol(i)].concat());
                if label_row(above) {
                    reply.changed.insert(i - 1, eol(i - 1).to_owned());
                }
            }
            if !continued {
                close_of_run = close;
            }
            edits = true;
            beside.push(start..i);
            start = end + 1;
        } else if path.is_some() && first.first() != Some(&SEARCH) && first.get(1) != Some(&SEARCH)
        {
            let path = path.unwrap_or_default();
            let written = if is_patch_file(path) {
                let exists = files.get(path).is_some_and(|text| !text.is_empty());
                exists && first.first().is_some_and(|line| line.starts_with("@@"))
            } else {
                holds_diff(info, inner)
            };
            if written {
                return Err(Invalid("a whole-file block holds a diff"));
            }
            edits = true;
            beside.push(start..i);
            start = end + 1;
        } else if first.iter().take(2).any(|line| *line == SEARCH) {
            edits = true;
            beside.push(start..i);
            start = end + 1;
        }
        i = end + 1;
    }
    beside.push(start.min(lines.len())..lines.len());
    let lost = |range: Range<usize>| {
        let text = |i: usize| match lines[i] {
            line if !used.contains(&i) => line,
            line if is_header_line(line) => "--- a/file",
            _ => "",
        };
        holds_edit(&range.map(text).collect::<Vec<_>>(), files)
    };
    if edits && beside.into_iter().any(lost) {
        return Err(Invalid("edits outside the patch"));
    }
    let Reply {
        above,
        mut changed,
        repeated,
        ..
    } = reply;
    if above.is_empty() && changed.is_empty() {
        return Ok(Cow::Borrowed(text));
    }
    for row in repeated {
        changed.entry(row).or_default();
    }
    let mut result = String::with_capacity(text.len() + 64);
    for (i, row) in source.iter().enumerate() {
        if let Some(header) = above.get(&i) {
            result.push_str(header);
        }
        match changed.get(&i) {
            Some(line) => result.push_str(line),
            None => {
                result.push_str(row.text);
                result.push_str(row.end);
            }
        }
    }
    Ok(Cow::Owned(result))
}

fn label_row(line: &str) -> bool {
    filename(line).is_some()
}
