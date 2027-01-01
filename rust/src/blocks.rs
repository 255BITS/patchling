//! Find the edits in a model reply, and apply path-labelled Aider edits.
//! Resolve a SEARCH against the original whole lines first. Only allow
//! indentation drift when there is no exact match.

use crate::PatchError::{self, Invalid};
use crate::{blank, labels, rows, split, unified, Edit, Files, Mode, Row, Section, Work, SPACE};
use std::borrow::Cow;
use std::collections::HashSet;

pub(crate) const SEARCH: &str = "<<<<<<< SEARCH";
const DIVIDER: &str = "=======";
pub(crate) const REPLACE: &str = ">>>>>>> REPLACE";

// A filename occupies its own line. Backticks allow spaces in paths.
pub(crate) fn filename(line: &str) -> Option<&str> {
    if let Some(quoted) = line.strip_prefix('`') {
        return quoted
            .strip_suffix('`')
            .filter(|name| !name.is_empty() && !name.contains(|c: char| c == '`' || c < ' '));
    }
    // A route such as app/[id]/page.tsx needs an extension.
    (plain(line) || (line.chars().all(route) && extension(line) && !outside(line))).then_some(line)
}

pub(crate) fn route(c: char) -> bool {
    is_plain(c) || "[]()$~#=,&".contains(c)
}

fn is_plain(c: char) -> bool {
    c.is_alphanumeric() || "_./@+-".contains(c)
}

pub(crate) fn plain(line: &str) -> bool {
    !line.is_empty() && line.chars().all(is_plain)
}

pub(crate) fn extension(line: &str) -> bool {
    line.rsplit_once('.').is_some_and(|(_, end)| {
        end.bytes().all(|b| b.is_ascii_alphanumeric())
            && end.bytes().any(|b| b.is_ascii_alphabetic())
    })
}

// A heading, a home directory, an alias or variable, or an attribute is not a
// relative path.
fn outside(line: &str) -> bool {
    let attribute = |(key, _): (&str, &str)| {
        ["file", "filename", "name", "path", "src", "title"]
            .iter()
            .any(|name| key.eq_ignore_ascii_case(name))
    };
    line.starts_with('#')
        || (line.starts_with(['~', '$']) && line.contains('/'))
        || line.split_once('=').is_some_and(attribute)
}

// Whether a line looks like the name of a file, although filename() may not
// accept it. Prose ends in a colon, or has no path with an extension.
fn names_file(line: &str) -> bool {
    let mut text = line.trim_matches(SPACE);
    for _ in 0..3 {
        text = text.strip_suffix(['`', '*']).unwrap_or(text);
    }
    if text.ends_with(':') || text.starts_with('<') || text.contains("://") {
        return false;
    }
    let slash = text.contains('/');
    if text.contains([' ', '\t']) {
        slash && extension(text)
    } else {
        slash || extension(text)
    }
}

// The path in an info string, after the language or alone.
pub(crate) fn info_target(info: &str) -> Option<&str> {
    match info.split_once(SPACE) {
        Some((_, name)) => Some(name.trim_matches(SPACE)),
        None => info.contains(['.', '/']).then_some(info),
    }
}

// Whether a whole file follows a raw patch, which would lose it. Hunk rows
// above a stray fence do not name one.
pub(crate) fn hides_file(lines: &[&str]) -> bool {
    let mut previous = "";
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        i += 1;
        let Some((close, info)) = fence(line) else {
            if line.starts_with(['-', '+', ' ', '\\', '@']) && !blank(line) {
                previous = "";
            } else if !blank(line) {
                previous = line;
            }
            continue;
        };
        let above = i > 1 && lines[i - 2] == previous;
        if (above && filename(previous).is_some())
            || names_file(previous)
            || info_target(info).is_some_and(names_file)
        {
            return true;
        }
        let rest = lines[i..].iter();
        i += 1 + rest
            .take_while(|s| s.trim_end_matches(SPACE) != close)
            .count();
        previous = "";
    }
    false
}

pub(crate) fn fence(s: &str) -> Option<(&str, &str)> {
    let marker = s.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let info = s.trim_start_matches(marker);
    let width = s.len() - info.len();
    (width >= 3 && !info.contains(['`', '~'])).then(|| (&s[..width], info.trim_matches(SPACE)))
}

// Whether the patch in a fence is a sample inside another fence, as in ```python.
fn holds_sample(lines: &[&str]) -> bool {
    let first = (0..lines.len()).find(|&i| unified::starts(&lines[i..]));
    let above = &lines[..first.unwrap_or(0)];
    let fence = above.iter().rev().find_map(|line| fence(line));
    fence.is_some_and(|(_, info)| !matches!(info, "" | "diff" | "patch"))
}

fn is_sentence(line: &str) -> bool {
    line.contains(' ') && line.ends_with(['.', ':', '!']) && line.starts_with(char::is_alphanumeric)
}

fn is_marker(row: &Row<'_>) -> bool {
    matches!(row.text, SEARCH | DIVIDER | REPLACE)
}

fn skip_empty<'a, 'b>(mut lines: &'a [Row<'b>]) -> &'a [Row<'b>] {
    while lines.first().is_some_and(|row| blank(row.text)) {
        lines = &lines[1..];
    }
    lines
}

/// One SEARCH/REPLACE block.
pub struct Block<'a> {
    search: Vec<Row<'a>>,
    replacement: Vec<Row<'a>>,
}

impl Block<'_> {
    /// Whether it would fill a file with a diff.
    pub fn writes_diff(&self, path: &str, files: &Files) -> bool {
        let rows: Vec<_> = self.replacement.iter().map(|row| row.text).collect();
        self.search.is_empty() && labels::writes_diff(path, "", &rows, files)
    }
}

/// Split a reply into edits. Text around them is ignored, but a reply that
/// mixes formats or leaves the target of an edit open is refused.
pub fn parse<'a>(text: &'a str, files: &Files, mode: Mode) -> Result<Vec<Section<'a>>, PatchError> {
    let rows = rows(text, false);
    let lines: Vec<_> = rows.iter().map(|row| row.text).collect();
    // Byte positions keep the exact text of a fence, whatever its line endings.
    let mut offsets = vec![0];
    for row in &rows {
        offsets.push(offsets[offsets.len() - 1] + row.text.len() + row.end.len());
    }
    let mut sections: Vec<Section<'a>> = Vec::new();
    let mut diffs = false;
    let mut example = false;
    let mut label_like = false;
    let mut unplaced = false;
    let mut lost = false;
    let mut misnamed = false;
    // Without these, a ======= line is ordinary prose around a raw patch.
    if ![SEARCH, "```", "~~~"].iter().any(|s| text.contains(s)) {
        return unified::parse(text, text, files, mode, true);
    }
    let mut i = 0;
    while i < rows.len() {
        let line = rows[i].text;
        if line.starts_with("@@") {
            return Err(Invalid("hunk without a file header"));
        }
        if unified::starts(&lines[i..]) {
            let rest = &lines[i + 1..];
            if misnamed
                || !sections.is_empty()
                || unified::hides_edit(rest, |s| fence(s).is_some())
                || hides_file(rest)
            {
                return Err(Invalid("mixed edit formats"));
            }
            return unified::parse(&text[offsets[i]..], text, files, mode, true);
        }
        let marker = is_marker(&rows[i]);
        let opening = fence(line);
        if !marker && opening.is_none() {
            label_like |= !blank(line) && !is_sentence(line);
            i += 1;
            continue;
        }
        if diffs && marker {
            return Err(Invalid("mixed edit formats"));
        }
        let previous = i.checked_sub(1).map_or("", |j| rows[j].text);
        let label = filename(previous);
        // Consecutive blocks for one file need a single label.
        let nonblank = rows[..i].iter().rfind(|row| !blank(row.text));
        let inherited = nonblank
            .filter(|row| row.text == REPLACE)
            .and_then(|_| sections.last())
            .map(|section| section.path.clone());
        let Some((close, info)) = opening else {
            let path = inherited.or(label.map(str::to_owned));
            let mut input = &rows[i..];
            sections.push(search(&mut input, path)?);
            i = rows.len() - input.len();
            continue;
        };

        let body_at = i + 1;
        let end = rows[body_at..]
            .iter()
            .position(|row| row.text.trim_end_matches(SPACE) == close);
        let closed = end.is_some();
        let end = end.map_or(rows.len(), |n| body_at + n);
        let quoted = previous.starts_with('`');
        let diff = matches!(info, "diff" | "patch") && !(quoted && label.is_some());
        let raw = &text[offsets[body_at]..offsets[end]];
        let mut body = &rows[body_at..end];
        i = end + 1;

        // Some agents put the path after the language, or use it as the info.
        let named = info_target(info);
        let mut path = label;
        if let Some(named) = named {
            let name = filename(named).filter(|name| !name.contains('='));
            if label.is_some() && label != name {
                return Err(Invalid("conflicting filenames"));
            }
            path = name;
        }

        // A one-word introduction such as "Patch" looks like a filename.
        // Give explicit diff fences priority. Backticks around the filename
        // still allow writing a patch itself as a literal whole file.
        let patch = (body_at..end).any(|j| unified::starts(&lines[j..end]));
        let bare = info.is_empty() && !plain(previous) && !(quoted && label.is_some());
        if (diff && (patch || body.iter().any(|row| row.text.starts_with("@@")))) || (bare && patch)
        {
            if (!diffs && !sections.is_empty()) || holds_sample(&lines[body_at..end]) {
                return Err(Invalid("mixed edit formats"));
            }
            // The reply stopped inside an open fence, so rows may be lost.
            if !closed {
                return Err(Invalid("unclosed code fence"));
            }
            diffs = true;
            sections.extend(unified::parse(raw, raw, files, mode, false)?);
            continue;
        }
        if diffs || (diff && label.is_some()) {
            return Err(Invalid("mixed diff and whole-file blocks"));
        }

        let content = skip_empty(body);
        if path.is_none() && content.get(1).is_some_and(|row| row.text == SEARCH) {
            path = filename(content[0].text);
            body = &content[usize::from(path.is_some())..];
        }
        let mut blocks = skip_empty(body);
        if !closed && (path.is_some() || blocks.first().is_some_and(is_marker)) {
            return Err(Invalid("unclosed code fence"));
        }
        if blocks.first().is_some_and(|row| row.text == SEARCH) {
            let path = path.map(str::to_owned).or(inherited);
            while !blocks.is_empty() {
                sections.push(search(&mut blocks, path.clone())?);
                blocks = skip_empty(blocks);
            }
        } else if let Some(path) = path {
            sections.push(Section {
                path: path.to_owned(),
                edit: Edit::Whole(raw),
            });
        } else if !sections.is_empty() {
            return Err(Invalid("missing filename"));
        } else {
            // A code example, which one sentence may introduce, is harmless.
            // Other text above it could name its target, and a SEARCH block
            // in it is a lost edit.
            let harmless = !diff && named.is_none() && !label_like && !body.iter().any(is_marker);
            example |= harmless;
            unplaced |= !harmless;
            lost |= body.iter().any(|row| row.text == SEARCH);
            misnamed |=
                nonblank.is_some_and(|row| names_file(row.text)) || named.is_some_and(names_file);
        }
    }
    if lost || (misnamed && !sections.is_empty()) {
        return Err(Invalid("missing filename"));
    }
    if sections.is_empty() && (mode == Mode::Anchored || unplaced || !example) {
        return Err(Invalid("no edits found"));
    }
    Ok(sections)
}

fn search<'b>(input: &mut &[Row<'b>], path: Option<String>) -> Result<Section<'b>, PatchError> {
    until(input, SEARCH)?;
    let path = path.ok_or(Invalid("missing filename"))?;
    let search = until(input, DIVIDER)?;
    let replacement = until(input, REPLACE)?;
    Ok(Section {
        path,
        edit: Edit::Search(vec![Block {
            search,
            replacement,
        }]),
    })
}

fn until<'b>(input: &mut &[Row<'b>], marker: &str) -> Result<Vec<Row<'b>>, PatchError> {
    let Some(i) = input.iter().position(is_marker) else {
        return Err(Invalid("incomplete SEARCH/REPLACE"));
    };
    if input[i].text != marker || (marker == SEARCH && i > 0) {
        return Err(Invalid("unexpected SEARCH/REPLACE marker"));
    }
    let body = input[..i].to_vec();
    *input = &input[i + 1..];
    Ok(body)
}

const COMMENTS: [&str; 10] = ["//", "#", "--", ";", "%", "/*", "*", "<!--", "{/*", "(*"];
const ELISION: &str = " the rest remainder remaining of this your file code class function \
    functions method methods content contents lines component script style styles html css \
    template module page section import imports test tests implementation logic is are remain \
    remains stay stays keep unchanged unmodified untouched same as before here omitted for \
    brevity existing previous other and ";

// A comment in place of code, such as "// ... existing code ..." or
// "# rest of the file unchanged". A bare ellipsis counts only at the left margin.
// Further in, it is a statement in Python.
fn is_elision(row: &str) -> bool {
    let dots = ["...", "\u{2026}"];
    if dots.contains(&row.trim_end_matches([' ', '\t'])) {
        return true;
    }
    let line = row.trim_matches(SPACE);
    if !COMMENTS.iter().any(|leader| line.starts_with(leader)) {
        return false;
    }
    let body = line.trim_start_matches(|c| "-/#;%*<!{( \t".contains(c));
    let word_end = |c: char| !c.is_ascii_alphanumeric() && c != '_';
    let code = |c: char| !word_end(c) || "$[{".contains(c);
    // "# ... and then retry" continues the sentence of an earlier comment.
    let goes_on = |text: &str| {
        let words = text.trim_start_matches([' ', '\t']);
        let word = words.split(word_end).next().unwrap_or("");
        words.len() < text.len()
            && ["and", "or", "but", "then", "so", "to"]
                .iter()
                .any(|name| word.eq_ignore_ascii_case(name))
    };
    if dots.iter().any(|s| {
        body.strip_prefix(s)
            .is_some_and(|t| !t.starts_with(code) && !goes_on(t))
    }) {
        return true;
    }
    let words = body
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|word| !word.is_empty())
        .map(|word| format!(" {} ", word.to_ascii_lowercase()));
    let telling = |word: &str| {
        [
            "rest",
            "remainder",
            "unchanged",
            "unmodified",
            "untouched",
            "same",
            "omitted",
            "existing",
        ]
        .iter()
        .any(|name| word.eq_ignore_ascii_case(name))
    };
    words.clone().count() > 1
        && words.into_iter().all(|word| ELISION.contains(&word))
        && (dots.iter().any(|s| body.contains(s)) || body.split(word_end).any(telling))
}

/// Whether a whole-file block stands for more than it holds. A comment that
/// the file already has is no evidence.
pub fn elides_file(original: &str, replacement: &str) -> bool {
    let lines = |text| rows(text, false).into_iter().map(|row| row.text);
    let mut found = lines(replacement)
        .filter(|line| is_elision(line))
        .peekable();
    found.peek().is_some() && {
        let known: HashSet<_> = lines(original)
            .map(|line| line.trim_matches(SPACE))
            .collect();
        found.any(|line| !known.contains(line.trim_matches(SPACE)))
    }
}

/// A row of the file during its edits.
struct Line<'a> {
    text: Cow<'a, str>,
    end: &'a str,
}

fn line<'a>(row: Row<'a>) -> Line<'a> {
    Line {
        text: Cow::Borrowed(row.text),
        end: row.end,
    }
}

/// Apply consecutive blocks for one file. Split and join its text only once.
pub fn apply(path: &str, blocks: &[Block<'_>], files: &mut Work<'_>) -> Result<(), PatchError> {
    let mut source: Option<Vec<_>> = files
        .get(path)
        .map(|text| split(text, false).map(line).collect());
    for block in blocks {
        if !block.search.is_empty() {
            let source = source
                .as_mut()
                .ok_or_else(|| PatchError::MissingFile(path.to_owned()))?;
            replace(path, source, &block.search, &block.replacement)?;
        } else if source.is_some_and(|lines| !lines.is_empty()) {
            return Err(PatchError::AlreadyExists(path.to_owned()));
        } else {
            source = Some(block.replacement.iter().copied().map(line).collect());
        }
    }
    let lines = source.unwrap_or_default();
    let mut text = String::with_capacity(lines.iter().map(|l| l.text.len() + l.end.len()).sum());
    for line in &lines {
        text.push_str(&line.text);
        text.push_str(line.end);
    }
    files.insert(path, text);
    Ok(())
}

fn trim(s: &str) -> &str {
    s.trim_end_matches([' ', '\t'])
}

fn indent(s: &str) -> &str {
    &s[..s.len() - s.trim_start_matches([' ', '\t']).len()]
}

/// Compare a block with a search of the same length, the row at `probe` first.
fn matches(
    block: &[Line<'_>],
    search: &[Row<'_>],
    probe: &mut usize,
    same: impl Fn(&Line<'_>, &Row<'_>) -> bool,
) -> bool {
    if !same(&block[*probe], &search[*probe]) {
        return false;
    }
    let failed = block.iter().zip(search).position(|(a, b)| !same(a, b));
    *probe = failed.unwrap_or(*probe);
    failed.is_none()
}

fn replace<'a>(
    name: &str,
    source: &mut Vec<Line<'a>>,
    search: &[Row<'_>],
    replacement: &[Row<'a>],
) -> Result<(), PatchError> {
    let windows = || source.windows(search.len()).enumerate();
    // Try the row which failed last first. A long block in a repetitive file
    // is then not compared in full at every place.
    let same = |a: &Line<'_>, b: &Row<'_>| a.text == b.text;
    let mut probe = 0;
    let mut exact = windows().filter(|(_, block)| matches(block, search, &mut probe, same));
    let (start, base, prefix) = if let Some((i, _)) = exact.next() {
        if exact.next().is_some() {
            return Err(PatchError::Ambiguous(name.to_owned()));
        }
        (i, "", "")
    } else {
        let missing = || PatchError::NoMatch(name.to_owned());
        let anchor = search
            .iter()
            .position(|row| !trim(row.text).is_empty())
            .ok_or_else(missing)?;
        let mut base = indent(search[anchor].text);
        for row in search
            .iter()
            .chain(replacement)
            .filter(|r| !trim(r.text).is_empty())
        {
            while !row.text.starts_with(base) {
                base = &base[..base.len() - 1];
            }
        }
        let anchor_text = &trim(search[anchor].text)[base.len()..];
        let mut probe = anchor;
        let mut sites = windows().filter_map(|(i, block)| {
            let prefix = trim(&block[anchor].text).strip_suffix(anchor_text)?;
            if !trim(prefix).is_empty() {
                return None;
            }
            let same = |a: &Line<'_>, b: &Row<'_>| {
                let expected = trim(b.text);
                let actual = trim(&a.text);
                if expected.is_empty() {
                    actual.is_empty()
                } else {
                    actual.strip_prefix(prefix) == expected.strip_prefix(base)
                }
            };
            matches(block, search, &mut probe, same).then_some((i, base, prefix))
        });
        let result = sites.next().ok_or_else(missing)?;
        if sites.next().is_some() {
            return Err(PatchError::Ambiguous(name.to_owned()));
        }
        result
    };

    let end = start + search.len();
    let ending = source[start..]
        .iter()
        .chain(source.iter())
        .find(|line| !line.end.is_empty())
        .map_or("\n", |line| line.end);
    let last = source[end - 1].end.is_empty();
    let mut fresh: Vec<_> = replacement
        .iter()
        .map(|row| Line {
            text: if trim(row.text).is_empty() || (prefix.is_empty() && base.is_empty()) {
                Cow::Borrowed(row.text)
            } else {
                Cow::Owned([prefix, &row.text[base.len()..]].concat())
            },
            end: ending,
        })
        .collect();
    if let Some(line) = fresh.last_mut().filter(|_| last) {
        line.end = "";
        if line.text.is_empty() {
            fresh.pop();
        }
    }
    let next = start + fresh.len();
    source.splice(start..end, fresh);
    // A carriage return can now meet the line feed of an empty row. Later
    // blocks must see one CRLF there, as if they read the text again.
    for i in [next, start] {
        if i > 0
            && i < source.len()
            && source[i - 1].end == "\r"
            && source[i].end == "\n"
            && source[i].text.is_empty()
        {
            source[i - 1].end = "\r\n";
            source.remove(i);
        }
    }
    Ok(())
}
