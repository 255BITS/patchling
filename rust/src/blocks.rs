//! Find the edits in a model reply, and apply path-labelled Aider edits.
//! Resolve a SEARCH against the original whole lines first. Only allow
//! indentation drift when there is no exact match.

use crate::PatchError::{self, Invalid};
use crate::{append, blank, rows, unified, Edit, Files, Mode, Row, Section, SPACE};

pub(crate) const SEARCH: &str = "<<<<<<< SEARCH";
const DIVIDER: &str = "=======";
const REPLACE: &str = ">>>>>>> REPLACE";

// A filename occupies its own line. Backticks allow spaces in paths.
fn filename(line: &str) -> Option<&str> {
    if let Some(quoted) = line.strip_prefix('`') {
        return quoted.strip_suffix('`').filter(|name| {
            !name.is_empty() && !name.contains(|c: char| c == '`' || c.is_ascii_control())
        });
    }
    let plain = |c: char| c.is_alphanumeric() || "_./@+-".contains(c);
    (!line.is_empty() && line.chars().all(plain)).then_some(line)
}

fn fence(s: &str) -> Option<(&str, &str)> {
    let marker = s.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let info = s.trim_start_matches(marker);
    let width = s.len() - info.len();
    (width >= 3 && !info.contains(['`', '~'])).then(|| (&s[..width], info.trim_matches(SPACE)))
}

fn is_sentence(line: &str) -> bool {
    line.contains(' ') && line.ends_with(['.', ':', '!']) && line.starts_with(char::is_alphanumeric)
}

fn is_marker(row: &Row<'_>) -> bool {
    matches!(row.text, SEARCH | DIVIDER | REPLACE)
}

fn render(lines: &[Row<'_>]) -> String {
    let mut text = String::new();
    append(&mut text, lines);
    text
}

fn skip_empty<'a, 'b>(mut lines: &'a [Row<'b>]) -> &'a [Row<'b>] {
    while lines.first().is_some_and(|row| blank(row.text)) {
        lines = &lines[1..];
    }
    lines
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
    // Without these, a ======= line is ordinary prose around a raw patch.
    if ![SEARCH, "```", "~~~"].iter().any(|s| text.contains(s)) {
        return unified::parse(text, text, files, mode);
    }
    let mut i = 0;
    while i < rows.len() {
        let line = rows[i].text;
        if line.starts_with("@@") {
            return Err(Invalid("hunk without a file header"));
        }
        if unified::starts(&lines[i..]) {
            if !sections.is_empty() || unified::hides_edit(&lines[i + 1..], |s| fence(s).is_some())
            {
                return Err(Invalid("mixed edit formats"));
            }
            return unified::parse(&text[offsets[i]..], text, files, mode);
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
        let inherited = rows[..i]
            .iter()
            .rfind(|row| !blank(row.text))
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
        let named = match info.split_once(SPACE) {
            Some((_, name)) => Some(name.trim_matches(SPACE)),
            None => info.contains(['.', '/']).then_some(info),
        };
        let mut path = label;
        if let Some(named) = named {
            let name = filename(named);
            if label.is_some() && label != name {
                return Err(Invalid("conflicting filenames"));
            }
            path = name;
        }

        // A one-word introduction such as "Patch" looks like a filename.
        // Give explicit diff fences priority. Backticks around the filename
        // still allow writing a patch itself as a literal whole file.
        let patch = (body_at..end).any(|j| unified::starts(&lines[j..end]));
        let bare = info.is_empty() && label.is_none();
        if (diff && (patch || body.iter().any(|row| row.text.starts_with("@@")))) || (bare && patch)
        {
            if !diffs && !sections.is_empty() {
                return Err(Invalid("mixed edit formats"));
            }
            diffs = true;
            sections.extend(unified::parse(raw, raw, files, mode)?);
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
        }
    }
    if lost {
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
        edit: Edit::Search {
            search,
            replacement,
        },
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

pub fn apply(
    path: &str,
    search: &[Row<'_>],
    replacement: &[Row<'_>],
    files: &mut Files,
) -> Result<(), PatchError> {
    let original = files.get(path);
    let output = if search.is_empty() {
        if original.is_some_and(|text| !text.is_empty()) {
            return Err(PatchError::AlreadyExists(path.to_owned()));
        }
        render(replacement)
    } else {
        let original = original.ok_or_else(|| PatchError::MissingFile(path.to_owned()))?;
        replace(path, &rows(original, false), search, replacement)?
    };
    files.insert(path.to_owned(), output);
    Ok(())
}

fn trim(s: &str) -> &str {
    s.trim_end_matches([' ', '\t'])
}

fn indent(s: &str) -> &str {
    &s[..s.len() - s.trim_start_matches([' ', '\t']).len()]
}

fn replace(
    name: &str,
    source: &[Row<'_>],
    search: &[Row<'_>],
    replacement: &[Row<'_>],
) -> Result<String, PatchError> {
    let windows = || source.windows(search.len()).enumerate();
    let mut exact =
        windows().filter(|(_, block)| block.iter().zip(search).all(|(a, b)| a.text == b.text));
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
        let mut matches = windows().filter_map(|(i, block)| {
            let prefix = trim(block[anchor].text).strip_suffix(anchor_text)?;
            if !trim(prefix).is_empty() {
                return None;
            }
            block
                .iter()
                .zip(search)
                .all(|(a, b)| {
                    let expected = trim(b.text);
                    let actual = trim(a.text);
                    if expected.is_empty() {
                        actual.is_empty()
                    } else {
                        actual.strip_prefix(prefix) == expected.strip_prefix(base)
                    }
                })
                .then_some((i, base, prefix))
        });
        let result = matches.next().ok_or_else(missing)?;
        if matches.next().is_some() {
            return Err(PatchError::Ambiguous(name.to_owned()));
        }
        result
    };

    let end = start + search.len();
    let ending = source[start..]
        .iter()
        .chain(source)
        .find(|r| !r.end.is_empty())
        .map_or("\n", |row| row.end);
    let mut result = render(&source[..start]);
    for (i, row) in replacement.iter().enumerate() {
        if trim(row.text).is_empty() {
            result.push_str(row.text);
        } else {
            result.push_str(prefix);
            result.push_str(&row.text[base.len()..]);
        }
        if i + 1 < replacement.len() || !source[end - 1].end.is_empty() {
            result.push_str(ending);
        }
    }
    append(&mut result, &source[end..]);
    Ok(result)
}
