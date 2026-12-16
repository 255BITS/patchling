//! Path-labelled Aider edits. Resolve a SEARCH against the original whole
//! lines first. Only allow indentation drift when there is no exact match.

use crate::PatchError::{self, Invalid};
use crate::{append, paths, rows, Files, Mode, Row};

const SEARCH: &str = "<<<<<<< SEARCH";
const DIVIDER: &str = "=======";
const REPLACE: &str = ">>>>>>> REPLACE";

fn label(name: &str) -> Result<&str, PatchError> {
    let name = if let Some(quoted) = name.strip_prefix('`') {
        quoted
            .strip_suffix('`')
            .ok_or(Invalid("unclosed filename"))?
    } else if name
        .chars()
        .all(|c| c.is_alphanumeric() || "_./@+-".contains(c))
    {
        name
    } else {
        return Err(Invalid("expected a filename"));
    };
    paths::validate(name)?;
    Ok(name)
}

fn fence(s: &str) -> Option<(&str, &str)> {
    let marker = match s.as_bytes().first()? {
        b'`' => '`',
        b'~' => '~',
        _ => return None,
    };
    let info = s.trim_start_matches(marker);
    let width = s.len() - info.len();
    (width >= 3).then(|| (&s[..width], info.trim()))
}

fn render(lines: &[Row<'_>]) -> String {
    let mut text = String::new();
    append(&mut text, lines);
    text
}

fn skip_empty<'a, 'b>(mut lines: &'a [Row<'b>]) -> &'a [Row<'b>] {
    while lines.first().is_some_and(|row| row.text.trim().is_empty()) {
        lines = &lines[1..];
    }
    lines
}

pub fn apply(
    patch: &str,
    files: &mut Files,
    mode: Mode,
    trace: Option<&mut crate::unified::anchored::Trace>,
) -> Result<(), PatchError> {
    let rows = rows(patch, false);
    let mut input = &rows[..];
    // A short explanatory sentence can introduce a labelled code block.
    if let Some(first) = input.first() {
        if first.text.contains(' ')
            && first.text.ends_with(['.', ':', '!'])
            && first.text.starts_with(char::is_alphanumeric)
            && input.len() > 1
        {
            input = skip_empty(&input[1..]);
        }
    }
    let first_block = input.len();
    while let Some(first) = input.first() {
        let standalone = input.len() == first_block;
        let mut path = None;
        if fence(first.text).is_none() {
            path = Some(label(first.text)?);
            input = &input[1..];
        }
        let line = input.first().ok_or(Invalid("missing file edit"))?.text;
        if let Some((close, info)) = fence(line) {
            let close_at = input[1..]
                .iter()
                .position(|s| s.text.trim_end() == close)
                .ok_or(Invalid("unclosed code fence"))?
                + 1;
            let mut body = &input[1..close_at];
            input = &input[close_at + 1..];
            // A one-word introduction such as "Patch" looks like a filename.
            // Give explicit diff fences priority. Backticks around the filename
            // still allow writing a patch itself as a literal whole file.
            if matches!(info, "diff" | "patch") && (path.is_none() || !first.text.starts_with('`'))
            {
                if !standalone || !skip_empty(input).is_empty() {
                    return Err(Invalid("mixed diff and whole-file blocks"));
                }
                let body = skip_empty(body);
                if body.is_empty() {
                    return Err(Invalid("empty diff fence"));
                }
                return crate::unified::apply(&render(body), files, mode, trace);
            }
            let header = info
                .split_once(' ')
                .map(|(_, p)| p.trim())
                .or_else(|| info.contains(['.', '/']).then_some(info));
            if let Some(header) = header {
                let name = label(header)?;
                if path.is_some_and(|p| p != name) {
                    return Err(Invalid("conflicting filenames"));
                }
                path = Some(name);
            }
            if path.is_none() && body.get(1).is_some_and(|row| row.text == SEARCH) {
                path = Some(label(body[0].text)?);
                body = &body[1..];
            }
            let mut remaining = skip_empty(body);
            // An unlabelled code example by itself has no target to edit.
            if path.is_none()
                && standalone
                && input.is_empty()
                && !body
                    .iter()
                    .any(|row| matches!(row.text, SEARCH | DIVIDER | REPLACE))
            {
                return Ok(());
            }
            let name = path.ok_or(Invalid("missing filename"))?;
            if remaining.first().is_some_and(|row| row.text == SEARCH) {
                searches(&mut remaining, name, files)?;
                if !remaining.is_empty() {
                    return Err(Invalid("unexpected content after SEARCH"));
                }
            } else {
                files.insert(name.to_owned(), render(body));
            }
        } else {
            searches(&mut input, path.ok_or(Invalid("missing filename"))?, files)?;
        }
        input = skip_empty(input);
    }
    Ok(())
}

fn until<'a, 'b>(input: &mut &'a [Row<'b>], marker: &str) -> Result<&'a [Row<'b>], PatchError> {
    let Some(i) = input
        .iter()
        .position(|r| matches!(r.text, SEARCH | DIVIDER | REPLACE))
    else {
        return Err(Invalid("incomplete SEARCH/REPLACE"));
    };
    if input[i].text != marker {
        return Err(Invalid("unexpected SEARCH/REPLACE marker"));
    }
    let body = &input[..i];
    *input = &input[i + 1..];
    Ok(body)
}

fn searches(input: &mut &[Row<'_>], name: &str, files: &mut Files) -> Result<(), PatchError> {
    loop {
        if input.first().map(|row| row.text) != Some(SEARCH) {
            return Err(Invalid("expected SEARCH"));
        }
        *input = &input[1..];
        let search = until(input, DIVIDER)?;
        let replacement = until(input, REPLACE)?;
        let original = files.get(name).map(String::as_str).unwrap_or_default();
        let output = if search.is_empty() {
            if !original.is_empty() {
                return Err(PatchError::AlreadyExists(name.to_owned()));
            }
            render(replacement)
        } else {
            replace(name, &rows(original, false), search, replacement)?
        };
        files.insert(name.to_owned(), output);
        *input = skip_empty(input);
        if input.first().map(|row| row.text) != Some(SEARCH) {
            return Ok(());
        }
    }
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
