use crate::blocks::SEARCH;
use crate::PatchError::{self, Invalid};
use crate::{append, blank, paths, rows, Edit, Files, Mode, Row, Section, Work, SPACE};
use std::collections::HashSet;

pub(crate) mod anchored;
mod source;
use anchored::Trace;
use source::Source;

const BEGIN: &str = "*** Begin Patch";
pub(crate) const END_OF_FILE: &str = "*** End of File";

#[derive(Clone, Copy, PartialEq)]
enum Change {
    Create,
    Update,
    Delete,
}

/// The operation and hunks of one section.
pub struct Patch<'a> {
    change: Change,
    hunks: Vec<Hunk<'a>>,
    /// A Git index line. Its counts and line endings are exact.
    indexed: bool,
    /// Uniform CRLF or CR framing, where a carriage return is never content.
    logical: bool,
    /// A header holds a carriage return.
    cr: bool,
    /// The patch holds a carriage return that is no part of a line ending.
    lone: bool,
    /// Git metadata names the operation.
    git_mode: bool,
    /// The section starts without "diff --git".
    bare: bool,
    /// Lines after a deletion header without a hunk.
    leftover: bool,
    /// Identical headers name two existing files.
    pub ambiguous: bool,
}

pub fn apply(
    patch: &Patch<'_>,
    path: &str,
    files: &mut Work<'_>,
    mode: Mode,
    mut trace: Option<&mut Trace>,
) -> Result<(), PatchError> {
    if let Some(t) = &mut trace {
        t.section += 1;
    }
    let blocked = trace.as_ref().is_some_and(|t| t.blocked);
    match patch.change {
        Change::Update => update(files, path, patch, mode, trace),
        _ if blocked => Ok(()),
        Change::Create => create(files, path, replay("", patch, path, Mode::Exact, None)?),
        Change::Delete => delete(files, path, patch),
    }
}

fn delete(files: &mut Work<'_>, path: &str, patch: &Patch<'_>) -> Result<(), PatchError> {
    let Some(original) = files.get(path) else {
        return Ok(());
    };
    let complete = if patch.hunks.is_empty() {
        // Git omits the hunks only for an empty file. A bare /dev/null header
        // is an explicit command to remove the target.
        if patch.git_mode || !patch.bare {
            original.is_empty()
        } else {
            !patch.leftover
        }
    } else {
        // Indexed Git patches spell out every removed byte. A changed
        // terminator counts as a local edit, including a missing final LF.
        let literal_cr = patch.reads_cr(original);
        patch.check_markers(literal_cr)?;
        let source = rows(original, literal_cr);
        source.len() == patch.ops().count()
            && source.iter().zip(patch.ops()).all(|(row, op)| {
                let unterminated = row.end.is_empty();
                row.text == if literal_cr { op.text } else { head(op.text) }
                    && (unterminated == op.no_newline || (unterminated && !patch.indexed))
                    && (!patch.indexed
                        || !patch.literal_cr()
                        || literal_cr
                        || op.text.ends_with('\r') == row.end.starts_with('\r'))
            })
    };
    if !complete {
        return Err(PatchError::IncompleteDeletion(path.to_owned()));
    }
    files.remove(path);
    Ok(())
}

fn create(files: &mut Work<'_>, path: &str, text: String) -> Result<(), PatchError> {
    if files
        .get(path)
        .is_some_and(|current| !current.is_empty() && current != text)
    {
        return Err(PatchError::AlreadyExists(path.to_owned()));
    }
    files.insert(path, text);
    Ok(())
}

fn update(
    files: &mut Work<'_>,
    path: &str,
    patch: &Patch<'_>,
    mode: Mode,
    trace: Option<&mut Trace>,
) -> Result<(), PatchError> {
    let original = files
        .get(path)
        .ok_or_else(|| PatchError::MissingFile(path.to_owned()))?;
    if !patch.hunks.is_empty() {
        let text = replay(original, patch, path, mode, trace)?;
        files.insert(path, text);
    } else if mode == Mode::Anchored && patch.bare {
        // A header pair promises an edit, so the proposal may be truncated.
        return Err(Invalid("update without hunks"));
    }
    Ok(())
}

// Mixed framing: a header can end in CR while CRs in body rows are file data.
pub(crate) fn head(line: &str) -> &str {
    line.strip_suffix('\r').unwrap_or(line)
}

pub(crate) fn is_begin(line: &str) -> bool {
    line.trim_end_matches(SPACE) == BEGIN
}

/// Whether a file section or an envelope starts here.
pub fn starts(lines: &[&str]) -> bool {
    is_header(lines) || lines.first().is_some_and(|s| is_begin(s))
}

// The name after a --- or +++ marker, which a model can write as -- or ++.
fn side<'a>(line: &'a str, marker: &str) -> Option<&'a str> {
    let rest = line.strip_prefix(marker)?;
    let name = rest.strip_prefix(&marker[..1]).unwrap_or(rest);
    let value = name.trim_start_matches([' ', '\t', '\x0b', '\x0c']);
    (value.len() < name.len() && !value.is_empty()).then_some(value)
}

// The names of a header pair. The old marker may be lost before "a/x", if the
// new side and a hunk follow.
pub(crate) fn pair<'a>(lines: &[&'a str]) -> Option<(&'a str, &'a str)> {
    let [old, new, rest @ ..] = lines else {
        return None;
    };
    let (old, new) = (head(old), head(new));
    let lost = old.starts_with("a/")
        && new.starts_with("+++ b/")
        && rest.first().is_some_and(|s| s.starts_with("@@"));
    let old = if lost { old } else { side(old, "--")? };
    Some((old, side(new, "++")?))
}

pub(crate) fn is_pair(lines: &[&str]) -> bool {
    pair(lines).is_some()
}

// The names of a Git header. A model can drop the command before "a/x b/x".
pub(crate) fn git_names<'a>(lines: &[&'a str]) -> Option<&'a str> {
    let line = head(lines.first()?);
    line.strip_prefix("diff --git ").or_else(|| {
        (line.starts_with("a/") && line.contains(" b/") && !is_pair(lines)).then_some(line)
    })
}

pub(crate) fn is_header(lines: &[&str]) -> bool {
    git_names(lines).is_some() || is_pair(lines)
}

/// Whether text after a raw patch holds a fenced patch or a SEARCH block.
pub fn hides_edit(lines: &[&str], fence: impl Fn(&str) -> bool) -> bool {
    let fenced = (0..lines.len()).find(|&i| fence(lines[i]));
    lines.contains(&SEARCH)
        || fenced.is_some_and(|start| (start + 1..lines.len()).any(|i| starts(&lines[i..])))
}

fn is_row(line: &str) -> bool {
    line.starts_with([' ', '+', '-'])
}

pub(crate) fn skip_blank<'a, 'b>(mut lines: &'b [&'a str]) -> &'b [&'a str] {
    while lines.first() == Some(&"") {
        lines = &lines[1..];
    }
    lines
}

// A hunk row can look like "--- a/x" too. Only the usual spelling of a file
// header with its hunk, or a hunkless deletion at the end, starts a section.
pub(crate) fn is_path_pair(lines: &[&str]) -> bool {
    names_one_path(lines)
        && match skip_blank(&lines[2..]).first() {
            Some(line) => line.starts_with("@@"),
            None => side(head(lines[1]), "++").is_some_and(|name| {
                let name = name.split_once('\t').map_or(name, |(name, _)| name);
                name.trim_end_matches(SPACE) == "/dev/null"
            }),
        }
}

/// Whether a header pair is in the usual spelling, whatever follows.
pub(crate) fn names_one_path(lines: &[&str]) -> bool {
    let [old, new, ..] = lines else {
        return false;
    };
    let (Some(old), Some(new)) = (
        head(old).strip_prefix("--- "),
        head(new).strip_prefix("+++ "),
    ) else {
        return false;
    };
    let [old, new] = [old, new].map(|s| {
        let name = s.split_once('\t').map_or(s, |(name, _)| name);
        name.trim_end_matches(SPACE)
    });
    if old == "/dev/null" || new == "/dev/null" {
        old != new
    } else {
        let quoted = old.strip_prefix('"').zip(new.strip_prefix('"'));
        let (old, new) = quoted.unwrap_or((old, new));
        old.strip_prefix("a/")
            .is_some_and(|x| !x.is_empty() && new.strip_prefix("b/") == Some(x))
    }
}

fn edge(lines: &[&str]) -> bool {
    lines[0].starts_with("@@") || is_header(lines)
}

// The length of a git format-patch signature and any mail after it.
pub(crate) fn signature(lines: &[&str]) -> Option<usize> {
    let [first, version, ..] = lines else {
        return None;
    };
    let digit = |c: char| c.is_ascii_digit();
    let minor = version.trim_start_matches(digit).strip_prefix('.')?;
    (head(first) == "-- " && version.starts_with(digit) && minor.starts_with(digit)).then(|| {
        (1..lines.len())
            .find(|&i| edge(&lines[i..]) || starts(&lines[i..]) || lines[i] == SEARCH)
            .unwrap_or(lines.len())
    })
}

// Count the lines after a complete section or hunk that belong to no file: a
// signature, commit metadata or prose. None means that they could hold an edit.
fn trailing(lines: &[&str]) -> Option<usize> {
    let first = *lines.first()?;
    if let Some(end) = signature(lines) {
        return Some(end);
    }
    if is_row(first) && !edge(lines) {
        return None;
    }
    let end = (0..lines.len())
        .find(|&i| edge(&lines[i..]) || lines[i].starts_with("*** "))
        .unwrap_or(lines.len());
    let payload = |s: &&str| {
        s.starts_with(['+', '-', '\\'])
            || s.starts_with("GIT binary patch")
            || s.starts_with("Binary files ")
            || *s == SEARCH
    };
    (!lines[..end].iter().any(payload)).then_some(end)
}

// Counts alone do not show that a reply stops in the middle of an edit, since
// models miscount often. But then they miss the same number of old and new rows,
// because the context is wrong. Lost changes make these numbers differ, or leave
// only context. A hunk for a new or empty file (`-0,0`) has no old rows to
// compare. A deletion has to match the whole file.
fn cut_off(patch: &Patch<'_>) -> bool {
    let Some(hunk) = patch
        .hunks
        .last()
        .filter(|_| patch.change != Change::Delete)
    else {
        return false;
    };
    let Some([[_, old], [_, new]]) = hunk.ranges.filter(|[old, _]| *old != [0, 0]) else {
        return false;
    };
    let missing = |count: usize, other: char| {
        count.checked_sub(hunk.ops.iter().filter(|op| op.kind != other).count())
    };
    let Some((old, new)) = missing(old, '+').zip(missing(new, '-')) else {
        return false;
    };
    match hunk.ops.last() {
        Some(last) if hunk.ops.iter().any(|op| op.kind != ' ') => last.kind != ' ' && old != new,
        _ => old + new > 0,
    }
}

/// Parse a patch. The line endings of all of `reply`, which contains it, decide
/// whether a carriage return belongs to a line ending. Nothing marks the end of an
/// `open` patch, so that the rest can be missing.
pub fn parse<'a>(
    text: &'a str,
    reply: &str,
    files: &Files,
    mode: Mode,
    open: bool,
) -> Result<Vec<Section<'a>>, PatchError> {
    let count = |end: &str| reply.matches(end).count();
    let cr = count("\n") == 0 && count("\r") > 0;
    let crlf = count("\r\n") > 0 && [count("\n"), count("\r")] == [count("\r\n"); 2];
    let lines: Vec<_> = text
        .split_terminator(if cr { '\r' } else { '\n' })
        .map(|s| if crlf { head(s) } else { s })
        .collect();
    let first = (0..lines.len())
        .find(|&i| starts(&lines[i..]))
        .ok_or(Invalid("no edits found"))?;
    if lines[..first].iter().any(|s| s.starts_with("@@")) {
        return Err(Invalid("hunk without a file header"));
    }
    if lines[..first].iter().any(|s| head(s) == SEARCH) {
        return Err(Invalid("mixed edit formats"));
    }
    let mut input = &lines[first..];
    let logical = cr || crlf;
    if !is_header(input) {
        return envelopes(input, mode, logical);
    }
    let mut sections = Vec::new();
    while !input.is_empty() {
        sections.push(section(&mut input, files, mode, logical)?);
    }
    if let Some(Edit::Unified(last)) = sections.last().map(|section| &section.edit) {
        if open && cut_off(last) {
            return Err(Invalid("truncated patch"));
        }
    }
    if text.ends_with('\r') {
        // No line feed follows this carriage return, so that it is no line ending.
        for section in &mut sections {
            if let Edit::Unified(patch) = &mut section.edit {
                patch.lone |= patch.ops().last().is_some_and(|op| op.text.ends_with('\r'));
            }
        }
    }
    Ok(sections)
}

fn envelopes<'a>(
    mut input: &[&'a str],
    mode: Mode,
    logical: bool,
) -> Result<Vec<Section<'a>>, PatchError> {
    let mut sections = Vec::new();
    let mut inside = false;
    while !input.is_empty() {
        let mixed = is_header(input);
        let directive = take(&mut input)?.trim_end_matches(SPACE);
        if !inside {
            // Prose may surround an envelope, but never another kind of edit.
            if directive == BEGIN {
                inside = true;
            } else if mixed || directive.starts_with("@@") || directive == SEARCH {
                return Err(Invalid("mixed envelope and other edits"));
            }
            continue;
        }
        if directive == "*** End Patch" {
            inside = false;
            continue;
        }
        if directive.is_empty() {
            continue;
        }
        let (op, path) = directive
            .split_once(" File:")
            .ok_or(Invalid("expected File directive"))?;
        let path = path.trim_matches(SPACE);
        if path.is_empty() || path.contains('\t') {
            return Err(Invalid("invalid envelope path"));
        }
        let mut count = input
            .iter()
            .take_while(|s| !s.starts_with("***") || s.trim_end_matches(SPACE) == END_OF_FILE)
            .count();
        let rest = &input[count..];
        while count > 0 && input[count - 1].is_empty() {
            count -= 1;
        }
        let mut body = &input[..count];
        input = rest;
        let (change, hunks) = match op {
            "*** Add" => {
                let ops = body
                    .iter()
                    .map(|line| {
                        let text = line.strip_prefix('+');
                        Ok(Op {
                            kind: '+',
                            text: text.ok_or(Invalid("expected + in Add File"))?,
                            no_newline: false,
                        })
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                let hunk = Hunk {
                    hint: Some(0),
                    ranges: None,
                    label: None,
                    cr: false,
                    lone: false,
                    marked: false,
                    eof: false,
                    ops,
                };
                (Change::Create, vec![hunk])
            }
            "*** Delete" if body.is_empty() => (Change::Delete, Vec::new()),
            "*** Update" => {
                let scope = Scope {
                    change: Change::Update,
                    mode,
                    indexed: false,
                    envelope: true,
                    source: None,
                };
                let mut hunks = Vec::new();
                if skip_blank(body)
                    .first()
                    .is_some_and(|s| s.starts_with("@@"))
                {
                    body = skip_blank(body);
                }
                loop {
                    hunks.push(Hunk::read(&mut body, &scope)?);
                    body = skip_blank(body);
                    match body.first() {
                        None => break,
                        Some(line) if line.starts_with("@@") => {}
                        _ => return Err(Invalid("bad hunk header")),
                    }
                }
                (Change::Update, hunks)
            }
            _ => return Err(Invalid("unexpected directive or Delete File body")),
        };
        sections.push(Section {
            path: path.to_owned(),
            edit: Edit::Unified(Patch {
                change,
                hunks,
                indexed: false,
                logical,
                cr: false,
                lone: false,
                git_mode: false,
                bare: true,
                leftover: false,
                ambiguous: false,
            }),
        });
    }
    if inside {
        return Err(Invalid("truncated patch"));
    }
    if sections.is_empty() {
        return Err(Invalid("empty envelope"));
    }
    Ok(sections)
}

fn take<'a>(lines: &mut &[&'a str]) -> Result<&'a str, PatchError> {
    let (line, rest) = lines.split_first().ok_or(Invalid("truncated patch"))?;
    *lines = rest;
    Ok(line)
}

enum Metadata {
    Operation(Change),
    /// Real hashes, so the counts and line endings are exact.
    Index,
    Other,
    Unknown,
}

// Classify an extended header of a Git section.
fn metadata(line: &str) -> Result<Metadata, PatchError> {
    let unsupported = [
        "rename from ",
        "rename to ",
        "copy from ",
        "copy to ",
        "GIT binary patch",
        "Binary files ",
    ];
    if unsupported.iter().any(|s| line.starts_with(s)) {
        return Err(Invalid("unsupported rename, copy or binary patch"));
    }
    // Symbolic links and submodules hold a target, not text to edit.
    let special = |mode: &str| {
        let mode = mode.trim_end_matches([' ', '\t']);
        matches!(mode, "120000" | "160000")
            .then_some(Invalid("unsupported symbolic link or submodule"))
            .map_or(Ok(()), Err)
    };
    let octal = |mode: &str| !mode.is_empty() && mode.bytes().all(|b| (b'0'..=b'7').contains(&b));
    let modes = [
        ("new file mode ", Metadata::Operation(Change::Create)),
        ("deleted file mode ", Metadata::Operation(Change::Delete)),
        ("old mode ", Metadata::Other),
        ("new mode ", Metadata::Other),
    ];
    for (prefix, kind) in modes {
        if let Some(mode) = line.strip_prefix(prefix) {
            special(mode)?;
            return Ok(if octal(mode) { kind } else { Metadata::Unknown });
        }
    }
    if let Some(index) = line.strip_prefix("index ") {
        special(index.split_once(' ').map_or("", |(_, mode)| mode))?;
        // Mixed framing can leave a second carriage return.
        let index = head(index);
        let (hashes, mode) = index.split_once(' ').unwrap_or((index, "100644"));
        // Models often invent the hashes.
        let hash =
            |s: &str| !s.is_empty() && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        let real = hashes
            .split_once("..")
            .is_some_and(|(old, new)| hash(old) && hash(new));
        return Ok(if real && octal(mode) {
            Metadata::Index
        } else {
            Metadata::Other
        });
    }
    let similarity = ["similarity index ", "dissimilarity index "];
    Ok(if similarity.iter().any(|s| line.starts_with(s)) {
        Metadata::Other
    } else {
        Metadata::Unknown
    })
}

/// The lines around a file's headers, above its first hunk.
#[derive(Default)]
struct Preamble<'a> {
    change: Option<Change>,
    indexed: bool,
    /// Text which is no metadata. Only changed rows in it matter.
    text: Vec<&'a str>,
}

impl<'a> Preamble<'a> {
    // Read to the next header or hunk. Return whether any line was not blank.
    fn read(&mut self, lines: &mut &[&'a str]) -> Result<bool, PatchError> {
        let mut filled = false;
        while !lines.is_empty() && !edge(lines) && signature(lines).is_none() {
            let line = head(take(lines)?);
            filled |= !blank(line);
            match metadata(line)? {
                Metadata::Operation(change) => {
                    if self.change.is_some_and(|c| c != change) {
                        return Err(Invalid("conflicting Git modes"));
                    }
                    self.change = Some(change);
                }
                Metadata::Index => self.indexed = true,
                Metadata::Other => {}
                Metadata::Unknown => self.text.push(line),
            }
        }
        Ok(filled)
    }

    // Without a hunk Git writes only metadata. Any other line can be a lost edit.
    fn foreign(&self) -> bool {
        let known = [
            "old mode ",
            "new mode ",
            "new file mode ",
            "deleted file mode ",
        ];
        let known = |s: &str| known.iter().any(|name| s.starts_with(name));
        self.text.iter().any(|s| !blank(s) && !known(s))
    }

    fn rows(&self) -> bool {
        self.text.iter().any(|s| s.starts_with(['+', '-', '\\']))
    }
}

fn section<'a>(
    lines: &mut &[&'a str],
    files: &Files,
    mode: Mode,
    logical: bool,
) -> Result<Section<'a>, PatchError> {
    let start = *lines;
    let mut git = None;
    let mut preamble = Preamble::default();
    let mut leftover = false;
    let bare = !lines[0].starts_with("diff --git ");
    if let Some(value) = git_names(lines) {
        git = Some(paths::git(value)?);
        take(lines)?;
        preamble.read(lines)?;
        if preamble.rows() {
            return Err(Invalid("rows without a hunk header"));
        }
    }
    let mut change = Change::Update;
    let mut names = (None, None);
    if let Some((old, new)) = pair(lines) {
        *lines = &lines[2..];
        let is_git = git.is_some();
        names = (paths::header(old, is_git)?, paths::header(new, is_git)?);
        // An empty side dated at the epoch is how diff -N spells /dev/null.
        let ranges = skip_blank(lines).first().and_then(|s| hunk_ranges(s));
        let dated = |value, i: usize| {
            paths::epoch(value) && ranges.is_some_and(|(r, _)| r[i] == Some("0,0"))
        };
        let absent = [
            names.0.is_none() || dated(old, 0),
            names.1.is_none() || dated(new, 1),
        ];
        change = match absent {
            [true, false] => Change::Create,
            [false, true] => Change::Delete,
            [false, false] => Change::Update,
            [true, true] => return Err(Invalid("missing path")),
        };
        leftover = preamble.read(lines)?;
        // "new file mode" may repeat the path on both sides. Otherwise they must agree.
        if preamble
            .change
            .is_some_and(|c| c != change && (c, change) != (Change::Create, Change::Update))
        {
            return Err(Invalid("Git metadata disagrees with file headers"));
        }
    }
    change = preamble.change.unwrap_or(change);
    let indexed = preamble.indexed;
    *lines = &lines[signature(lines).unwrap_or(0)..];
    let (path, ambiguous) = paths::resolve(names.0.as_deref(), names.1.as_deref(), git, files)?;
    let hunkless = !lines.first().is_some_and(|s| s.starts_with("@@"));
    let indented = |s: &&str| s.trim_start_matches([' ', '\t']).starts_with("@@");
    // A deletion without a hunk has to account for its rows itself.
    if (preamble.rows() && !(hunkless && change == Change::Delete))
        || (hunkless && change == Change::Create && preamble.text.iter().any(|s| !blank(s)))
        || (hunkless && mode == Mode::Anchored && !bare && preamble.foreign())
        || preamble
            .text
            .iter()
            .any(|s| indented(s) || *s == SEARCH || starts(&[s]))
    {
        return Err(Invalid("rows without a hunk header"));
    }
    let header = &start[..start.len() - lines.len()];
    let cr = header.iter().any(|s| head(s).contains('\r'));
    let lone = header.iter().any(|s| head(head(s)).contains('\r'));
    let mut hunks = Vec::new();
    let scope = Scope {
        change,
        mode,
        indexed,
        envelope: false,
        source: files.get(&path).map(String::as_str),
    };
    loop {
        let next = skip_blank(lines);
        if !next.first().is_some_and(|s| s.starts_with("@@")) {
            break;
        }
        *lines = next;
        hunks.push(Hunk::read(lines, &scope)?);
    }
    *lines = skip_blank(lines);
    if !lines.is_empty() && !is_header(lines) {
        return Err(Invalid("expected --- header"));
    }
    Ok(Section {
        path,
        edit: Edit::Unified(Patch {
            change,
            hunks,
            indexed,
            logical,
            cr,
            lone,
            git_mode: preamble.change.is_some(),
            bare,
            leftover,
            ambiguous,
        }),
    })
}

impl Patch<'_> {
    fn ops(&self) -> impl Iterator<Item = &Op<'_>> {
        self.hunks.iter().flat_map(|h| &h.ops)
    }

    // Git's index line marks even an LF-only insertion as literal file data.
    // Without it, let model patches inherit each source line's terminator.
    fn literal_cr(&self) -> bool {
        !self.logical
            && (self.indexed
                || self.cr
                || self.hunks.iter().any(|h| h.cr)
                || self.ops().any(|op| op.text.contains('\r')))
    }

    // Whether the line endings in the rows are data for this file. If every line of the
    // file ends the same way, they say nothing, in whatever mixture a model or an editor
    // left them. But they are data if Git wrote the patch and its old rows still end like
    // the file, or if a hunk removes a row and adds it again with another ending.
    fn reads_cr(&self, original: &str) -> bool {
        if !self.literal_cr() {
            return false;
        }
        let Some(ending) = uniform(original) else {
            return true;
        };
        if self.lone
            || self.hunks.iter().any(|h| h.lone)
            || self.ops().any(|op| head(op.text).contains('\r'))
        {
            return true;
        }
        let in_header = self.cr || self.hunks.iter().any(|h| h.cr || h.marked);
        let has_cr = |op: &Op<'_>| op.text.ends_with('\r');
        let mut old = self.ops().filter(|op| op.kind != '+').peekable();
        if !in_header && !self.ops().any(has_cr) {
            // Chats and editors drop each CR from a Git patch. Without an old row,
            // nothing shows it.
            return ending != "\r" && old.peek().is_none();
        }
        ending == "\r"
            || self.hunks.iter().any(Hunk::changes_endings)
            || (self.indexed
                && old.peek().is_some()
                && old.all(|op| has_cr(op) == (ending == "\r\n")))
    }

    fn check_markers(&self, literal_cr: bool) -> Result<(), PatchError> {
        if literal_cr && self.hunks.iter().any(|h| h.marked) {
            return Err(Invalid("bad end-of-file marker"));
        }
        Ok(())
    }

    // The hunks without the line endings that are no data.
    fn logical_hunks(&self) -> Vec<Hunk<'_>> {
        let mut hunks = self.hunks.clone();
        for op in hunks.iter_mut().flat_map(|h| &mut h.ops) {
            op.text = head(op.text);
        }
        hunks
    }
}

#[derive(Clone)]
struct Op<'a> {
    kind: char,
    text: &'a str,
    no_newline: bool,
}

/// What a hunk needs to know about its section.
struct Scope<'a> {
    change: Change,
    mode: Mode,
    indexed: bool,
    envelope: bool,
    source: Option<&'a str>,
}

#[derive(Clone)]
struct Hunk<'a> {
    /// The declared position, or None for a hunk without line numbers.
    hint: Option<usize>,
    ranges: Option<[[usize; 2]; 2]>,
    /// A source line above the edit, as in "@@ class B:".
    label: Option<&'a str>,
    /// The header holds a carriage return.
    cr: bool,
    /// That carriage return is no part of a line ending.
    lone: bool,
    /// An end-of-file marker ends with a carriage return.
    marked: bool,
    /// The edit ends at the last line of the file.
    eof: bool,
    ops: Vec<Op<'a>>,
}

// The ending of every line, if there is only one.
fn uniform(text: &str) -> Option<&'static str> {
    let count = |end: &str| text.matches(end).count();
    match [count("\n"), count("\r"), count("\r\n")] {
        [0, 0, _] => None,
        [_, 0, _] => Some("\n"),
        [0, _, _] => Some("\r"),
        [lf, cr, both] => (lf == both && cr == both).then_some("\r\n"),
    }
}

fn range(raw: &str) -> Result<(usize, usize), PatchError> {
    let (start, count) = raw.split_once(',').unwrap_or((raw, "1"));
    let number = |s: &str| {
        if s.len() > 32 || !s.bytes().all(|b| b.is_ascii_digit()) {
            return Err(Invalid("bad hunk range"));
        }
        s.parse::<usize>().map_err(|_| Invalid("bad hunk range"))
    };
    let count = number(count)?;
    // A zero-length range denotes the gap after the specified line.
    let index = number(start)?
        .checked_sub(usize::from(count > 0))
        .ok_or(Invalid("zero line number"))?;
    Ok((index, count))
}

// The ranges of "@@ -1,2 +1,2 @@ heading" and the heading. Either range can be missing.
fn hunk_ranges(header: &str) -> Option<([Option<&str>; 2], &str)> {
    let mut rest = header.strip_prefix("@@")?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let mut side = |marker: &str| {
        let Some(range) = rest.strip_prefix(marker) else {
            return Some(None);
        };
        let (range, _) = range.split_once(' ')?;
        rest = &rest[marker.len() + range.len()..];
        let (start, count) = range.split_once(',').unwrap_or((range, "1"));
        (digits(start) && digits(count)).then_some(Some(range))
    };
    let ranges = [side(" -")?, side(" +")?];
    Some((ranges, rest.strip_prefix(" @@")?))
}

fn doubled(op: &Op<'_>) -> bool {
    op.kind == '+' && op.text.starts_with('+') && !op.text.starts_with("++")
}

// An editor can strip the space of a blank context row. `end` remembers the
// next nonblank row, so that a long blank run is scanned once.
fn blank_context(lines: &[&str], i: usize, end: &mut usize) -> bool {
    if !lines[i].is_empty() {
        return false;
    }
    if *end <= i {
        *end = lines.len() - skip_blank(&lines[i..]).len();
    }
    let next = &lines[*end..];
    next.first().is_some_and(|s| is_row(s)) && !is_pair(next)
}

// The end of a hunk whose rows match both declared counts exactly.
fn counted_rows(
    lines: &[&str],
    mut open: [usize; 2],
    ends: impl Fn(&[&str]) -> bool,
) -> Option<usize> {
    let mut i = 0;
    let mut nonblank = 0;
    while open != [0, 0] {
        let rest = &lines[i..];
        let row = *rest.first()?;
        if ends(rest) {
            return None;
        }
        let sides = match row.as_bytes().first() {
            Some(b'\\') => [0, 0],
            Some(b'-') => [1, 0],
            Some(b'+') => [0, 1],
            Some(b' ') => [1, 1],
            _ if blank_context(lines, i, &mut nonblank) => [1, 1],
            _ => return None,
        };
        open = [
            open[0].checked_sub(sides[0])?,
            open[1].checked_sub(sides[1])?,
        ];
        i += 1;
    }
    Some(i + usize::from(lines.get(i).is_some_and(|s| s.starts_with('\\'))))
}

/// The rows of a counted hunk, with its header.
pub(crate) fn counted(lines: &[&str], ends: impl Fn(&[&str]) -> bool) -> Option<usize> {
    let ([Some(old), Some(new)], _) = hunk_ranges(lines[0].trim_end_matches(SPACE))? else {
        return None;
    };
    let count = |side| range(side).ok().map(|(_, count)| count);
    counted_rows(&lines[1..], [count(old)?, count(new)?], ends).map(|end| end + 1)
}

impl Scope<'_> {
    fn ends_hunk(&self, lines: &[&str]) -> bool {
        if self.indexed || self.envelope || !is_path_pair(lines) {
            return false;
        }
        let deleted = head(&lines[0][1..]);
        !self
            .source
            .is_some_and(|s| s.split(['\r', '\n']).any(|line| line == deleted))
    }

    fn counted(&self, lines: &[&str], open: [usize; 2]) -> Option<usize> {
        counted_rows(lines, open, |rest| self.ends_hunk(rest))
    }

    // The next boundary after missing or inaccurate counts. A header pair is
    // recognizable by the hunk which follows it, or by complete counts above.
    fn lenient(&self, lines: &[&str], complete: Option<usize>) -> usize {
        let section = |rest: &[&str]| {
            !self.envelope
                && (git_names(rest).is_some()
                    || is_pair(rest)
                        && (complete.is_some()
                            || skip_blank(&rest[2..])
                                .first()
                                .is_some_and(|s| s.starts_with("@@"))
                            || self.ends_hunk(rest)))
        };
        let mut nonblank = 0;
        (complete.unwrap_or(0)..lines.len())
            .find(|&i| {
                let rest = &lines[i..];
                let blank_row = self.mode == Mode::Anchored;
                section(rest)
                    || rest[0].starts_with("@@")
                    || rest[0].starts_with("***")
                    || rest[0].is_empty() && !(blank_row && blank_context(lines, i, &mut nonblank))
            })
            .unwrap_or(lines.len())
    }
}

impl<'a> Hunk<'a> {
    fn read(lines: &mut &[&'a str], scope: &Scope<'_>) -> Result<Self, PatchError> {
        let anchored = scope.mode == Mode::Anchored;
        // Counts are evidence in strict modes, Git patches and deletions.
        let recount = anchored && scope.change != Change::Delete && !scope.indexed;
        let mut hint = None;
        let mut ranges = None;
        let mut label = None;
        let mut declared = None;
        let (mut cr, mut lone) = (false, false);
        // The first hunk of an Update File body can omit its header.
        if !scope.envelope || lines.first().is_some_and(|s| s.starts_with("@@")) {
            let line = take(lines)?;
            let header = line.trim_end_matches(SPACE);
            cr = head(line).contains('\r');
            lone = head(head(line)).contains('\r');
            match hunk_ranges(header) {
                Some(([Some(old), Some(new)], _)) => {
                    if anchored
                        && [old, new]
                            .iter()
                            .flat_map(|side| side.split(','))
                            .any(|value| value.parse::<u64>().is_ok_and(|n| n > (1_u64 << 53) - 1))
                    {
                        return Err(Invalid("hunk range exceeds portable precision"));
                    }
                    let (index, removed) = range(old)?;
                    let (new_index, added) = range(new)?;
                    ranges = Some([
                        [index + usize::from(removed > 0), removed],
                        [new_index + usize::from(added > 0), added],
                    ]);
                    hint = Some(index);
                    declared = Some([removed, added]);
                }
                Some(([None, None], heading)) => label = Some(heading),
                None if header == "@@" || scope.envelope => {
                    let text = header[2..].trim_matches(SPACE);
                    cr = text.contains('\r');
                    lone = cr;
                    label = Some(text);
                }
                _ => return Err(Invalid("bad hunk header")),
            }
            label = label
                .map(|s| s.trim_matches(SPACE))
                .filter(|s| !s.is_empty());
        }

        let complete = declared.and_then(|open| scope.counted(lines, open));
        let junk = complete.and_then(|end| match &lines[end..] {
            [] => Some(0),
            rest => trailing(rest),
        });
        let end = match complete {
            Some(end) if junk.is_some() || !recount => end,
            None if declared.is_some() && !recount => return Err(Invalid("hunk count mismatch")),
            _ => scope.lenient(lines, complete),
        };
        let mut body = &lines[..end];
        while anchored && body.last() == Some(&"") {
            body = &body[..body.len() - 1];
        }
        if body.len() < end && !recount {
            return Err(Invalid("hunk ends in a stripped blank row"));
        }
        let ops = operations(body)?;
        let marked = body
            .iter()
            .any(|s| s.starts_with('\\') && s.ends_with('\r'));
        *lines = &lines[end + junk.unwrap_or(0)..];
        let next = skip_blank(lines);
        let eof = next
            .first()
            .is_some_and(|s| s.trim_end_matches(SPACE) == END_OF_FILE);
        if eof {
            *lines = &next[1..];
        }

        let count = |other: char| ops.iter().filter(|op| op.kind != other).count();
        match scope.change {
            Change::Create => {
                if count('+') > 0 || declared.is_some_and(|[old, _]| old > 0) {
                    return Err(Invalid("new file with old rows"));
                }
                // There is one insertion point, whatever the old start says.
                hint = Some(0);
            }
            Change::Delete if count('-') > 0 => {
                return Err(Invalid("deletion with new rows"));
            }
            _ => {}
        }
        // "++x" can mean a doubled marker or a line that starts with "+".
        // Exact counts and an ordinary addition favor the literal reading.
        if scope.mode != Mode::Exact
            && !scope.indexed
            && ops.iter().any(doubled)
            && (declared != Some([count('+'), count('-')])
                || ops.iter().all(|op| op.kind != '+' || doubled(op)))
        {
            return Err(Invalid("ambiguous addition"));
        }
        Ok(Self {
            hint,
            ranges,
            label,
            cr,
            lone,
            marked,
            eof,
            ops,
        })
    }

    // Retry only a single -...+... replacement, never a sequence of edits.
    // Discard the line-number hint as well as the stale context so the old
    // block must identify exactly one place in the entire file.
    fn recover(&self, source: &Source<'_>, path: &str) -> Result<(Self, usize), PatchError> {
        let missing = || PatchError::NoMatch(path.to_owned());
        let first = self
            .ops
            .iter()
            .position(|op| op.kind != ' ')
            .ok_or_else(missing)?;
        let last = self
            .ops
            .iter()
            .rposition(|op| op.kind != ' ')
            .ok_or_else(missing)?;
        let edit = &self.ops[first..=last];
        let removed = edit.iter().take_while(|op| op.kind == '-').count();
        let (before, after) = edit.split_at(removed);
        if self.ops.iter().any(|op| op.no_newline)
            || before.iter().all(|op| op.text.trim().is_empty())
            || after.iter().all(|op| op.text.trim().is_empty())
            || after
                .iter()
                .any(|op| op.kind != '+' || op.text.starts_with('+'))
        {
            return Err(missing());
        }
        // Do not introduce an identifier copied from stale context if it no
        // longer occurs anywhere in the file. Rust does no identifier repair.
        let words = |ch: char| !ch.is_alphanumeric() && ch != '_' && ch != '$';
        let added: HashSet<_> = after.iter().flat_map(|op| op.text.split(words)).collect();
        let mut copied: HashSet<_> = self
            .ops
            .iter()
            .filter(|op| op.kind == ' ')
            .flat_map(|op| op.text.split(words))
            .filter(|s| !s.is_empty() && added.contains(s))
            .collect();
        for row in source.iter() {
            if copied.is_empty() {
                break;
            }
            for word in row.text.split(words) {
                copied.remove(word);
            }
        }
        if !copied.is_empty() {
            return Err(missing());
        }
        let mut replacement = Self {
            hint: None,
            ranges: None,
            label: None,
            cr: false,
            lone: false,
            marked: false,
            eof: false,
            ops: edit.to_vec(),
        };
        let start = replacement.locate(source, 0, path)?;
        // The hunk's label still has to allow this place.
        if self
            .narrow(source, 0, &[[start, removed]], |_| [start, start + removed])
            .is_empty()
        {
            return Err(missing());
        }
        if self.in_other_block(source, start, start + removed) {
            return Err(missing());
        }
        if source[start + removed - 1].end.is_empty() {
            replacement.ops[last - first].no_newline = true;
        }
        Ok((replacement, start))
    }

    // Without a line number only sites after earlier edits compete. Prefer the
    // last line for an end-of-file marker. Otherwise use a label which names
    // exactly one line of the file. It keeps the sites whose changed rows are in
    // the more deeply indented block below that line, or those which hold the
    // line itself. A lone site below that block is refused. Several stay, so
    // that the hunk is ambiguous. Without such a block every site below the
    // label remains.
    fn narrow(
        &self,
        source: &Source<'_>,
        cursor: usize,
        sites: &[[usize; 2]],
        changed: impl Fn(usize) -> [usize; 2],
    ) -> Vec<usize> {
        let all: Vec<_> = (0..sites.len()).collect();
        if self.hint.is_some() {
            return all;
        }
        let keep = |from: &[usize], test: &dyn Fn(&[usize; 2]) -> bool| {
            let kept: Vec<_> = from.iter().copied().filter(|&i| test(&sites[i])).collect();
            (!kept.is_empty()).then_some(kept)
        };
        let ahead = keep(&all, &|[start, _]| *start >= cursor).unwrap_or(all);
        if self.eof {
            if let Some(last) = keep(&ahead, &|[start, length]| start + length == source.len()) {
                return last;
            }
        }
        let Some(line) = self.label.and_then(|label| source.named(label)) else {
            return ahead;
        };
        let below = keep(&ahead, &|[start, length]| start + length > line).unwrap_or_default();
        if below.is_empty() {
            return below;
        }
        let indent = |i: usize| {
            let text = source[i].text;
            text.len() - text.trim_start_matches(SPACE).len()
        };
        let mut rows = (line + 1..source.len()).filter(|&i| !blank(source[i].text));
        let deeper = |i: &usize| indent(*i) > indent(line);
        let Some(end) = rows
            .next()
            .filter(deeper)
            .map(|_| rows.find(|i| !deeper(i)).unwrap_or(source.len()))
        else {
            return below;
        };
        let inside: Vec<_> = below
            .iter()
            .copied()
            .filter(|&i| {
                let [from, to] = changed(i);
                sites[i][0] <= line || (from > line && to <= end)
            })
            .collect();
        if inside.is_empty() && below.len() > 1 {
            below
        } else {
            inside
        }
    }

    // Whether a row is removed and added again with another line ending.
    fn changes_endings(&self) -> bool {
        let side = |kind: char| {
            let ops = self.ops.iter().filter(move |op| op.kind == kind);
            ops.map(|op| op.text).collect::<HashSet<_>>()
        };
        let (removed, added) = (side('-'), side('+'));
        let only = |one: &HashSet<&str>, other: &HashSet<&str>| {
            one.iter()
                .any(|text| text.strip_suffix('\r').is_some_and(|s| other.contains(s)))
        };
        only(&removed, &added) || only(&added, &removed)
    }

    // Models copy blank rows from the prompt that are past the end of the file. Leave out
    // the fewest blank context rows at the end of a hunk, so that the other old rows end at
    // the last line. None if the hunk fits as it is, or not even then.
    fn without_blank_end(&self, source: &Source<'_>) -> Option<(Self, usize)> {
        let starts = |ops: &[Op<'_>]| {
            let old: Vec<_> = ops.iter().filter(|op| op.kind != '+').collect();
            let same = |at: &usize| {
                source[*at..]
                    .iter()
                    .zip(&old)
                    .all(|(r, o)| r.text == o.text)
            };
            let found = source.starts(&old, 0, 0).into_iter().filter(same);
            found.take(2).collect::<Vec<_>>()
        };
        for end in (1..self.ops.len()).rev() {
            let op = &self.ops[end];
            if op.kind != ' ' || !blank(op.text) || op.no_newline {
                return None;
            }
            let kept = &self.ops[..end];
            let old: Vec<_> = kept.iter().filter(|op| op.kind != '+').collect();
            let Some(start) = source.len().checked_sub(old.len()) else {
                continue;
            };
            let last = source[start..].iter().zip(&old);
            if old.iter().all(|op| blank(op.text))
                || last.clone().any(|(row, op)| row.text != op.text)
            {
                continue;
            }
            let only = starts(&self.ops).is_empty() && starts(kept).first() == Some(&start);
            let mut hunk = self.clone();
            hunk.ops.truncate(end);
            return only.then_some((hunk, start));
        }
        None
    }

    // Whether the line number tells that the place is above the end of the hunk before it,
    // at `cursor`. Then a later copy of the rows is another place. `highest` is the highest
    // line number so far.
    fn is_above(&self, source: &Source<'_>, cursor: usize, highest: usize) -> bool {
        let old: Vec<_> = self.ops.iter().filter(|op| op.kind != '+').collect();
        let Some(hint) = self.hint.filter(|_| !old.is_empty()) else {
            return false;
        };
        let fits = |at: usize| {
            source
                .get(at..at + old.len())
                .is_some_and(|rows| rows.iter().zip(&old).all(|(row, op)| row.text == op.text))
        };
        (hint < cursor && fits(hint))
            || (hint < highest
                && source
                    .starts(&old, 0, 0)
                    .into_iter()
                    .find(|&at| fits(at))
                    .is_some_and(|at| at < cursor))
    }

    // Whether the context above an edit belongs to another block than the place at
    // `start..end`: a quoted row is in the file once, and its block ends before that place.
    // Any other context row near the place, on its own side of the edit, outweighs that.
    fn in_other_block(&self, source: &Source<'_>, start: usize, end: usize) -> bool {
        let key = |text: &str| {
            let text: String = text.split_whitespace().collect();
            text.trim_end_matches(';').to_owned()
        };
        let indent = |text: &str| text.len() - text.trim_start_matches([' ', '\t']).len();
        let here = indent(source[start].text);
        let closer = |text: &str| {
            let text = text.strip_suffix([';', ',']).unwrap_or(text);
            text.chars().all(|c| " \t})]".contains(c))
        };
        let [above, below] = outer_context(&self.ops);
        let last = self.ops.len() - below;
        let keys: Vec<_> = source.iter().map(|row| key(row.text)).collect();
        let mut found = false;
        for (k, op) in self.ops.iter().enumerate() {
            if op.kind != ' ' || !op.text.contains(|c: char| c.is_ascii_alphanumeric()) {
                continue;
            }
            let wanted = key(op.text);
            let rows: Vec<_> = (0..keys.len()).filter(|&i| keys[i] == wanted).collect();
            let (ahead, distance) = if k < above {
                (true, above - k)
            } else {
                (false, k + 1 - last)
            };
            let near = rows.iter().any(|&row| {
                let gap = if ahead {
                    start.checked_sub(row)
                } else {
                    (row + 1).checked_sub(end)
                };
                gap.is_some_and(|gap| gap > 0 && gap <= 2 * distance + 3)
            });
            if let &[row] = &rows[..] {
                let depth = indent(source[row].text);
                // Near the place, only the head of a block is certain to be another one.
                if ahead && row < start && (!near || depth < here) {
                    let closed = (row + 1..start).any(|i| {
                        let text = source[i].text;
                        // Not deeper than the quoted row, or less deep than the edit
                        !closer(text) && (indent(text) <= depth || indent(text) < here)
                    });
                    if closed {
                        found = true;
                        continue;
                    }
                }
            }
            if near {
                return false;
            }
        }
        found
    }

    // An insertion without old rows fits an empty file, or without line numbers
    // goes after the last line.
    fn insertion(&self, source: &[Row<'_>]) -> Result<usize, PatchError> {
        let numbered = self.ranges.is_some_and(|[old, _]| old[0] > 0);
        if (self.hint.is_none() && self.eof) || (source.is_empty() && !numbered) {
            Ok(source.len())
        } else {
            Err(Invalid("insertion without an anchor"))
        }
    }

    fn locate(&self, source: &Source<'_>, cursor: usize, path: &str) -> Result<usize, PatchError> {
        let original: Vec<_> = self.ops.iter().filter(|op| op.kind != '+').collect();
        let missing = || PatchError::NoMatch(path.to_owned());
        if original.is_empty() {
            if self.hint.is_none() {
                return self.insertion(source);
            }
            // An insertion without anchor lines must have a valid coordinate.
            return self
                .hint
                .filter(|i| (cursor..=source.len()).contains(i))
                .ok_or_else(missing);
        }
        let matches = |rows: &[Row<'_>]| {
            rows.iter()
                .zip(&original)
                .all(|(row, op)| row.text == op.text && (!op.no_newline || row.end.is_empty()))
        };
        if let Some(i) = self.hint {
            if i >= cursor
                && source
                    .get(i..)
                    .and_then(|s| s.get(..original.len()))
                    .is_some_and(matches)
            {
                return Ok(i);
            }
        }
        let length = original.len();
        let starts = source.starts(&original, cursor, 0);
        // An end-of-file marker never outweighs the line number. If the copy nearest
        // to that line is not the marked one, no copy fits all the evidence.
        let marked = original.iter().any(|op| op.no_newline);
        let nearest = self.hint.filter(|_| marked).and_then(|hint| {
            let same = |&start: &usize| {
                let rows = &source[start..start + length];
                rows.iter()
                    .zip(&original)
                    .all(|(row, op)| row.text == op.text)
            };
            let copies = starts.iter().copied().filter(same);
            copies.min_by_key(|start| start.abs_diff(hint))
        });
        let mut candidates = starts
            .into_iter()
            .filter(|&start| matches(&source[start..start + length]))
            .map(|start| [start, length]);
        let first = candidates.next().ok_or_else(missing)?;
        if nearest.is_some_and(|start| start != first[0]) {
            return Err(PatchError::Ambiguous(path.to_owned()));
        }
        // Without evidence a second site already proves the ambiguity.
        let limit = if self.eof || self.label.is_some() {
            usize::MAX
        } else {
            1
        };
        let sites: Vec<_> = [first].into_iter().chain(candidates.take(limit)).collect();
        let [above, below] = outer_context(&self.ops);
        let changed = |i: usize| {
            let [start, length] = sites[i];
            [start + above, start + length - below]
        };
        match self.narrow(source, cursor, &sites, changed)[..] {
            [] => Err(missing()),
            [only] => Ok(sites[only][0]),
            _ => Err(PatchError::Ambiguous(path.to_owned())),
        }
    }
}

// The number of context rows above the first and below the last change.
fn outer_context(ops: &[Op<'_>]) -> [usize; 2] {
    let above = ops.iter().take_while(|op| op.kind == ' ').count();
    let below = ops[above..].iter().rev().take_while(|op| op.kind == ' ');
    [above, below.count()]
}

fn operations<'a>(rows: &[&'a str]) -> Result<Vec<Op<'a>>, PatchError> {
    let mut ops: Vec<Op<'a>> = Vec::with_capacity(rows.len());
    for row in rows {
        let (kind, text) = match row.as_bytes().first() {
            Some(&prefix @ (b' ' | b'+' | b'-')) => (char::from(prefix), &row[1..]),
            Some(b'\\') => {
                let last = ops
                    .last_mut()
                    .filter(|op| !op.no_newline && head(row) == "\\ No newline at end of file")
                    .ok_or(Invalid("bad end-of-file marker"))?;
                last.no_newline = true;
                continue;
            }
            None => (' ', *row),
            _ => return Err(Invalid("expected a hunk row")),
        };
        ops.push(Op {
            kind,
            text,
            no_newline: false,
        });
    }
    if ops.iter().all(|op| op.kind == ' ') {
        return Err(Invalid("hunk without changes"));
    }
    for other in ['+', '-'] {
        let mut side = ops.iter().rev().filter(|op| op.kind != other).skip(1);
        if side.any(|op| op.no_newline) {
            return Err(Invalid("misplaced end-of-file marker"));
        }
    }
    Ok(ops)
}

fn replay(
    original: &str,
    patch: &Patch<'_>,
    path: &str,
    mode: Mode,
    trace: Option<&mut Trace>,
) -> Result<String, PatchError> {
    let anchored = mode == Mode::Anchored;
    let keep_bom =
        original.starts_with('\u{feff}') && !patch.ops().any(|op| op.text.starts_with('\u{feff}'));
    let original = if keep_bom { &original[3..] } else { original };
    let literal_cr = patch.reads_cr(original);
    patch.check_markers(literal_cr)?;
    let logical;
    let hunks = if literal_cr || !patch.literal_cr() {
        &patch.hunks[..]
    } else {
        logical = patch.logical_hunks();
        &logical[..]
    };
    let source = Source::new(rows(original, literal_cr), hunks);
    let comments =
        anchored && !patch.indexed && !literal_cr && anchored::allow_comments(original, &source);
    let ordered;
    let hunks = if let Some(trace) = trace {
        ordered = anchored::ordered(hunks, &source, path, comments, trace)?;
        &ordered[..]
    } else {
        hunks
    };
    let fallback_end = source
        .iter()
        .rev()
        .find(|r| !r.end.is_empty())
        .map_or("\n", |r| r.end);
    let mut result = String::with_capacity(original.len());
    let mut cursor = 0;
    let mut ended = false;
    let mut highest = 0;
    for hunk in hunks {
        let recovered;
        let shorter = (!anchored)
            .then(|| hunk.without_blank_end(&source))
            .flatten();
        let hunk = shorter.as_ref().map_or(hunk, |(hunk, _)| hunk);
        if !anchored {
            if hunk.is_above(&source, cursor, highest) {
                return Err(PatchError::Ambiguous(path.to_owned()));
            }
            highest = highest.max(hunk.hint.unwrap_or(0));
        }
        let (hunk, start) = if anchored {
            (hunk, hunk.hint.ok_or(Invalid("missing source range"))?)
        } else {
            match hunk.locate(&source, cursor, path) {
                Ok(start) => (hunk, start),
                Err(PatchError::NoMatch(_))
                    if mode == Mode::Recover
                        && hunks.len() == 1
                        && !patch.indexed
                        && !literal_cr =>
                {
                    let (replacement, start) = hunk.recover(&source, path)?;
                    recovered = replacement;
                    (&recovered, start)
                }
                Err(error) => return Err(error),
            }
        };
        if ended && start != cursor {
            return Err(Invalid("content after end-of-file marker"));
        }
        // The anchored plan has checked this.
        let old = hunk.ops.iter().filter(|op| op.kind != '+').count();
        if !anchored && old > 0 && anchored::repeated(&hunk.ops, &source, [start, old]).is_some() {
            return Err(PatchError::Ambiguous(path.to_owned()));
        }
        append(&mut result, &source[cursor..start]);
        cursor = start;
        let mut removed = start;
        let mut added = 0;
        for op in &hunk.ops {
            if op.kind != '-' && ended {
                return Err(Invalid("content after end-of-file marker"));
            }
            match op.kind {
                '-' => {
                    if added > 0 {
                        removed = cursor;
                        added = 0;
                    }
                    cursor += 1;
                }
                '+' => {
                    // Inherit removed lines' endings in order. Pure insertions
                    // use the preceding line (the first line at the start).
                    let index = (removed + added).min(cursor.saturating_sub(1));
                    let end = source
                        .get(index)
                        .map(|r| r.end)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(fallback_end);
                    if !(result.is_empty()
                        || result.ends_with('\n')
                        || !literal_cr && result.ends_with('\r'))
                    {
                        result.push_str(end);
                    }
                    result.push_str(op.text);
                    if !op.no_newline {
                        result.push_str(end);
                    }
                    ended = op.no_newline;
                    added += 1;
                }
                _ => {
                    append(&mut result, &source[cursor..cursor + 1]);
                    cursor += 1;
                    removed = cursor;
                    added = 0;
                    ended = op.no_newline;
                }
            }
        }
    }
    if ended && cursor != source.len() {
        return Err(Invalid("content after end-of-file marker"));
    }
    append(&mut result, &source[cursor..]);
    if keep_bom {
        result.insert(0, '\u{feff}');
    }
    Ok(result)
}
