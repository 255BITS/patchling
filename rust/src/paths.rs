use crate::PatchError::{self, Invalid};
use crate::{Files, SPACE};

pub fn validate(path: &str) -> Result<(), PatchError> {
    let bytes = path.as_bytes();
    let drive = bytes.len() > 1 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    // Windows resolves ".git." and the short name "git~1" to ".git" as well.
    let git = |part: &str| {
        let name = part.trim_end_matches(['.', ' ']);
        name.eq_ignore_ascii_case(".git") || name.eq_ignore_ascii_case("git~1")
    };
    if drive
        || path.contains('\\')
        || path.chars().any(|c| c.is_ascii_control() && c != '\t')
        || path
            .split('/')
            .any(|part| matches!(part, "" | "." | "..") || git(part))
    {
        return Err(PatchError::UnsafePath(path.to_owned()));
    }
    Ok(())
}

// Git quotes paths as C strings, encoding non-ASCII bytes in octal.
pub fn decode(name: &str) -> Result<String, PatchError> {
    if !name.starts_with('"') {
        return Ok(name.to_owned());
    }
    let invalid = || Invalid("malformed quoted path");
    let body = name[1..].strip_suffix('"').ok_or_else(invalid)?;
    let mut bytes = body.bytes();
    let mut result = Vec::new();
    while let Some(byte) = bytes.next() {
        result.push(match byte {
            b'"' => return Err(invalid()),
            b'\\' => match bytes.next().ok_or_else(invalid)? {
                c @ (b'"' | b'\\') => c,
                b'a' => 7,
                b'b' => 8,
                b't' => b'\t',
                b'n' => b'\n',
                b'v' => 11,
                b'f' => 12,
                b'r' => b'\r',
                first @ b'0'..=b'3' => {
                    let mut n = first - b'0';
                    for _ in 0..2 {
                        let digit = bytes
                            .next()
                            .filter(|b| (b'0'..=b'7').contains(b))
                            .ok_or_else(invalid)?;
                        n = n * 8 + (digit - b'0');
                    }
                    n
                }
                _ => return Err(invalid()),
            },
            c => c,
        });
    }
    if result.contains(&0) {
        return Err(invalid());
    }
    String::from_utf8(result).map_err(|_| invalid())
}

/// Quote a path that a header line could not hold as it is.
pub fn encode(path: &str) -> String {
    let odd = |c: char| matches!(c, '"' | '\\') || c.is_ascii_control();
    if !path.contains(odd) && !path.starts_with(' ') && !path.ends_with(' ') {
        return path.to_owned();
    }
    let mut result = String::from('"');
    for c in path.chars() {
        match c {
            '"' | '\\' => result.extend(['\\', c]),
            _ if c.is_ascii_control() => result.push_str(&format!("\\{:03o}", u32::from(c))),
            _ => result.push(c),
        }
    }
    result.push('"');
    result
}

/// Parse a single --- or +++ path, retaining spaces inside it and ignoring
/// timestamps. Trailing spaces belong to the path only in a Git section.
pub fn header(value: &str, git: bool) -> Result<Option<String>, PatchError> {
    let raw = match value.split_once('\t') {
        Some((name, _)) => name,
        None if git => value,
        None => value.trim_end_matches(SPACE),
    };
    if raw == "/dev/null" {
        return Ok(None);
    }
    let name = decode(raw)?;
    if name.is_empty() || name == "/dev/null" {
        return Err(Invalid("missing path"));
    }
    Ok(Some(name))
}

/// GNU diff -N marks an absent file with the Unix epoch in the local zone.
pub fn epoch(value: &str) -> bool {
    let number = |s: Option<&str>, limit: i32| {
        let s = s.filter(|s| s.len() == 2 && s.bytes().all(|b| b.is_ascii_digit()))?;
        s.parse::<i32>().ok().filter(|n| *n < limit)
    };
    let seconds = |stamp: &str| {
        let mut fields = stamp.split(' ');
        let day = match fields.next()? {
            "1970-01-01" => 0,
            "1969-12-31" => -86400,
            _ => return None,
        };
        let (time, zone) = (fields.next()?, fields.next()?);
        let (time, fraction) = time.split_once('.').unwrap_or((time, "0"));
        let mut clock = time.split(':');
        let mut total = day;
        for (unit, limit) in [(3600, 24), (60, 60), (1, 60)] {
            total += unit * number(clock.next(), limit)?;
        }
        let offset = 3600 * number(zone.get(1..3), 24)? + 60 * number(zone.get(3..), 60)?;
        let sign = match zone.as_bytes()[0] {
            b'+' => 1,
            b'-' => -1,
            _ => return None,
        };
        let whole = !fraction.is_empty() && fraction.bytes().all(|b| b == b'0');
        (whole && clock.next().is_none() && fields.next().is_none())
            .then_some(total - sign * offset)
    };
    value
        .trim_end_matches([' ', '\t'])
        .rsplit_once('\t')
        .is_some_and(|(_, stamp)| seconds(stamp) == Some(0))
}

// Default and mnemonic prefixes, including reverse patches.
fn paired<'a>(old: &'a str, new: &str) -> Option<&'a str> {
    let ((a, from), (b, to)) = (old.split_once('/')?, new.split_once('/')?);
    [("a", "b"), ("i", "w"), ("c", "i"), ("c", "w"), ("1", "2")]
        .iter()
        .any(|&(left, right)| from == to && ((a, b) == (left, right) || (a, b) == (right, left)))
        .then_some(from)
}

fn stripped(name: &str) -> &str {
    name.strip_prefix("a/")
        .or_else(|| name.strip_prefix("b/"))
        .unwrap_or(name)
}

pub struct GitPaths {
    from: String,
    to: String,
    pub path: String,
}

// A regular Git section repeats the same name on both sides. A space inside a
// filename (including " b/") must not be mistaken for the boundary.
pub fn git(value: &str) -> Result<GitPaths, PatchError> {
    let invalid = || Invalid("expected matching Git paths");
    // A carriage return never separates the names.
    let gap = [' ', '\t', '\x0b', '\x0c'];
    let mid = value.len() / 2;
    let halves = value.get(..mid).zip(value.get(mid..));
    let (old, new) = halves
        .filter(|_| value.len() % 2 == 1)
        .and_then(|(old, rest)| Some((old, rest.strip_prefix(' ')?)))
        .or_else(|| value.trim_matches(SPACE).split_once(gap))
        .ok_or_else(invalid)?;
    let new = new.trim_start_matches(gap);
    // Git quotes a name with a tab, so nothing here is a timestamp.
    let (from, to) = (decode(old)?, decode(new)?);
    // --no-prefix leaves the entire name intact, even a directory called "a".
    let path = if from == to {
        from.clone()
    } else {
        paired(&from, &to).ok_or_else(invalid)?.to_owned()
    };
    if path.is_empty() {
        return Err(invalid());
    }
    Ok(GitPaths { from, to, path })
}

/// Select the target of a header pair. The flag reports that identical names
/// denote two existing files, with and without the prefix.
pub fn resolve(
    old: Option<&str>,
    new: Option<&str>,
    git: Option<GitPaths>,
    files: &Files,
) -> Result<(String, bool), PatchError> {
    if let Some(names) = git {
        let differs = |side: Option<&str>, expected: &str| {
            side.is_some_and(|s| s != expected && s != names.path && stripped(s) != names.path)
        };
        if differs(old, &names.from) || differs(new, &names.to) {
            return Err(Invalid("Git metadata disagrees with file headers"));
        }
        return Ok((names.path, false));
    }
    let mut ambiguous = false;
    let path = match (old, new) {
        (None, Some(path)) | (Some(path), None) => stripped(path),
        (Some(a), Some(b)) if a == b => {
            let short = stripped(a);
            let literal = short != a && files.contains_key(a);
            ambiguous = literal && files.contains_key(short);
            if literal && !ambiguous {
                a
            } else {
                short
            }
        }
        (Some(a), Some(b)) => paired(a, b)
            .or_else(|| (stripped(a) == stripped(b)).then(|| stripped(a)))
            .ok_or(Invalid("mismatched paths or unsupported rename"))?,
        (None, None) => "",
    };
    if path.is_empty() {
        return Err(Invalid("missing path"));
    }
    Ok((path.to_owned(), ambiguous))
}
