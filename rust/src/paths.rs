use crate::PatchError::{self, Invalid};

pub fn validate(path: &str) -> Result<(), PatchError> {
    if path.contains('\\')
        || path.chars().any(|c| c.is_control() && c != '\t')
        || path.as_bytes().get(1) == Some(&b':')
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(PatchError::UnsafePath(path.to_owned()));
    }
    Ok(())
}

// Git quotes paths as C strings, encoding non-ASCII bytes in octal.
fn decode(name: &str) -> Result<String, PatchError> {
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
                b't' => b'\t',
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
    String::from_utf8(result).map_err(|_| invalid())
}

/// Parse a single --- or +++ path, retaining unquoted spaces and ignoring timestamps.
pub fn header(value: &str) -> Result<Option<String>, PatchError> {
    let name = decode(value.split('\t').next().unwrap_or_default())?;
    if name == "/dev/null" {
        return Ok(None);
    }
    validate(&name)?;
    Ok(Some(name))
}

fn paired(old: &str, new: &str) -> Result<String, PatchError> {
    // --no-prefix leaves the entire name intact, even a directory called "a".
    if old == new {
        return Ok(old.to_owned());
    }
    if let (Some((a, from)), Some((b, to))) = (old.split_once('/'), new.split_once('/')) {
        // Default and mnemonic prefixes, including reverse patches.
        for (left, right) in [("a", "b"), ("i", "w"), ("c", "i"), ("c", "w"), ("1", "2")] {
            if from == to && ((a, b) == (left, right) || (a, b) == (right, left)) {
                return Ok(from.to_owned());
            }
        }
    }
    Err(Invalid("mismatched paths or unsupported rename"))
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
    let mid = value.len() / 2;
    let old = value.get(..mid).ok_or_else(invalid)?;
    let new = value
        .get(mid..)
        .and_then(|s| s.strip_prefix(' '))
        .ok_or_else(invalid)?;
    let from = header(old)?.ok_or_else(invalid)?;
    let to = header(new)?.ok_or_else(invalid)?;
    let path = paired(&from, &to)?;
    validate(&path)?;
    Ok(GitPaths { from, to, path })
}

pub fn resolve(
    old: Option<&str>,
    new: Option<&str>,
    git: Option<GitPaths>,
) -> Result<String, PatchError> {
    if let Some(names) = git {
        if old.is_some_and(|s| s != names.from) || new.is_some_and(|s| s != names.to) {
            return Err(Invalid("Git metadata disagrees with file headers"));
        }
        return Ok(names.path);
    }
    let path = match (old, new) {
        (None, Some(p)) => p.strip_prefix("b/").unwrap_or(p).to_owned(),
        (Some(p), None) => p.strip_prefix("a/").unwrap_or(p).to_owned(),
        (Some(a), Some(b)) => paired(a, b)?,
        _ => return Err(Invalid("missing path")),
    };
    validate(&path)?;
    Ok(path)
}
