use crate::PatchError::{self, Invalid};
use crate::{append, paths, rows, Files, Mode, Row};

pub(crate) mod anchored;
use anchored::Trace;

#[derive(Clone, Copy, PartialEq)]
enum Change {
    Create,
    Update,
    Delete,
}

struct Section {
    path: String,
    change: Change,
    literal: bool,
}

pub fn apply(
    diff: &str,
    files: &mut Files,
    mode: Mode,
    mut trace: Option<&mut Trace>,
) -> Result<(), PatchError> {
    if mode == Mode::Anchored && !diff.contains('\n') && diff.contains('\r') {
        return apply(&diff.replace('\r', "\n"), files, mode, trace);
    }
    let crlf = diff
        .split_once('\n')
        .is_some_and(|(first, _)| first.ends_with('\r'));
    let lines: Vec<_> = diff
        .split_terminator('\n')
        .map(|s| {
            if crlf {
                s.strip_suffix('\r').unwrap_or(s)
            } else {
                s
            }
        })
        .collect();
    let mut input = &lines[..];
    if input.first() == Some(&"*** Begin Patch") {
        return envelopes(input, files, mode, trace);
    }
    while !input.is_empty() {
        let Section {
            path,
            change,
            literal,
        } = section(&mut input)?;
        let mut hunks = Vec::new();
        while input.first().is_some_and(|s| s.starts_with("@@")) {
            let recount = mode == Mode::Anchored && change != Change::Delete && !literal;
            hunks.push(Hunk::read(&mut input, recount, change == Change::Create)?);
        }
        let replay_mode = match (literal, mode) {
            (true, Mode::Anchored) => Mode::AnchoredLiteral,
            (true, _) => Mode::Literal,
            (false, mode) => mode,
        };
        let blocked = trace.as_deref_mut().is_some_and(|t| t.begin(&path));
        match change {
            Change::Update => update(files, &path, &hunks, replay_mode, trace.as_deref_mut())?,
            _ if blocked => (),
            Change::Create => create(files, &path, replay("", &hunks, &path, Mode::Exact, None)?)?,
            Change::Delete => delete(files, &path, &hunks, literal)?,
        }
        while input.first() == Some(&"") {
            input = &input[1..];
        }
    }
    Ok(())
}

fn delete(
    files: &mut Files,
    path: &str,
    hunks: &[Hunk<'_>],
    literal: bool,
) -> Result<(), PatchError> {
    let removed = hunks.iter().flat_map(|h| &h.ops);
    let incomplete = || PatchError::IncompleteDeletion(path.to_owned());
    if removed.clone().any(|op| op.kind != '-') {
        return Err(incomplete());
    }
    let Some(original) = files.get(path) else {
        return Ok(());
    };
    if literal {
        // Indexed Git patches spell out every removed byte. A changed
        // terminator counts as a local edit, including a missing final LF.
        let mut rest = original.as_str();
        for op in removed {
            rest = rest.strip_prefix(op.text).ok_or_else(incomplete)?;
            if !op.no_newline {
                rest = rest.strip_prefix('\n').ok_or_else(incomplete)?;
            } else if !rest.is_empty() {
                return Err(incomplete());
            }
        }
        if !rest.is_empty() {
            return Err(incomplete());
        }
    } else if !hunks.is_empty() && !replay(original, hunks, path, Mode::Exact, None)?.is_empty() {
        return Err(incomplete());
    }
    files.remove(path);
    Ok(())
}

fn create(files: &mut Files, path: &str, text: String) -> Result<(), PatchError> {
    if files
        .get(path)
        .is_some_and(|current| !current.is_empty() && current != &text)
    {
        return Err(PatchError::AlreadyExists(path.to_owned()));
    }
    files.insert(path.to_owned(), text);
    Ok(())
}

fn update(
    files: &mut Files,
    path: &str,
    hunks: &[Hunk<'_>],
    mode: Mode,
    trace: Option<&mut Trace>,
) -> Result<(), PatchError> {
    if hunks.is_empty() {
        return Err(Invalid("update without hunks"));
    }
    let original = files
        .get_mut(path)
        .ok_or_else(|| PatchError::MissingFile(path.to_owned()))?;
    *original = replay(original, hunks, path, mode, trace)?;
    Ok(())
}

fn envelopes(
    mut input: &[&str],
    files: &mut Files,
    mode: Mode,
    mut trace: Option<&mut Trace>,
) -> Result<(), PatchError> {
    while !input.is_empty() {
        if take(&mut input)? != "*** Begin Patch" {
            return Err(Invalid("expected Begin Patch"));
        }
        if input.first() == Some(&"*** End Patch") {
            return Err(Invalid("empty envelope"));
        }
        loop {
            let directive = take(&mut input)?;
            if directive == "*** End Patch" {
                break;
            }
            let (op, path) = directive
                .split_once(" File:")
                .ok_or(Invalid("expected File directive"))?;
            let path = path.trim();
            paths::validate(path)?;
            let count = input.iter().take_while(|s| !s.starts_with("*** ")).count();
            let (body, rest) = input.split_at(count);
            input = rest;
            let blocked = trace.as_deref_mut().is_some_and(|t| t.begin(path));
            match op {
                "*** Add" => {
                    let mut text = String::new();
                    for line in body {
                        text.push_str(
                            line.strip_prefix('+')
                                .ok_or(Invalid("expected + in Add File"))?,
                        );
                        text.push('\n');
                    }
                    if !blocked {
                        create(files, path, text)?;
                    }
                }
                "*** Delete" if body.is_empty() => {
                    if !blocked {
                        files.remove(path);
                    }
                }
                "*** Update" => {
                    let mut normalized = Vec::new();
                    if !body.first().is_some_and(|s| s.starts_with("@@")) {
                        normalized.push("@@");
                    }
                    for line in body {
                        normalized.push(if line.starts_with("@@ ") && !line.starts_with("@@ -") {
                            "@@"
                        } else {
                            line
                        });
                    }
                    let mut remaining = &normalized[..];
                    let mut hunks = Vec::new();
                    while !remaining.is_empty() {
                        hunks.push(Hunk::read(&mut remaining, mode == Mode::Anchored, false)?);
                    }
                    update(files, path, &hunks, mode, trace.as_deref_mut())?;
                    if input.first() == Some(&"*** End of File") {
                        take(&mut input)?;
                    }
                }
                _ => return Err(Invalid("unexpected directive or Delete File body")),
            }
        }
    }
    Ok(())
}

fn take<'a>(lines: &mut &[&'a str]) -> Result<&'a str, PatchError> {
    let (line, rest) = lines.split_first().ok_or(Invalid("truncated patch"))?;
    *lines = rest;
    Ok(line)
}

fn section(lines: &mut &[&str]) -> Result<Section, PatchError> {
    let mut git = None;
    let mut mode = None;
    let mut indexed = false;
    if let Some(value) = lines.first().and_then(|s| s.strip_prefix("diff --git ")) {
        let git_path = paths::git(value)?;
        take(lines)?;
        if let Some(meta) = lines.first() {
            mode = match *meta {
                "new file mode 100644" | "new file mode 100755" => Some(Change::Create),
                "deleted file mode 100644" | "deleted file mode 100755" => Some(Change::Delete),
                _ => None,
            };
            if mode.is_some() {
                take(lines)?;
            }
        }
        if let Some(index) = lines.first().and_then(|s| s.strip_prefix("index ")) {
            let hashes = index.split(' ').next().unwrap_or_default();
            let hex = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit());
            if !hashes
                .split_once("..")
                .is_some_and(|(old, new)| hex(old) && hex(new))
            {
                return Err(Invalid("malformed Git index"));
            }
            indexed = true;
            take(lines)?;
        }
        // Git emits only metadata for empty-file additions and deletions.
        if lines.is_empty() || lines[0].starts_with("diff --git ") {
            return Ok(Section {
                path: git_path.path,
                change: mode.ok_or(Invalid("Git section without changes"))?,
                literal: true,
            });
        }
        git = Some(git_path);
    }
    let old = take(lines)?
        .strip_prefix("--- ")
        .ok_or(Invalid("expected --- header"))?;
    let new = take(lines)?
        .strip_prefix("+++ ")
        .ok_or(Invalid("expected +++ header"))?;
    let old = paths::header(old)?;
    let new = paths::header(new)?;
    let change = match (&old, &new) {
        (None, Some(_)) => Change::Create,
        (Some(_), None) => Change::Delete,
        (Some(_), Some(_)) => Change::Update,
        _ => return Err(Invalid("missing path")),
    };
    if mode.is_some_and(|m| m != change) {
        return Err(Invalid("Git metadata disagrees with file headers"));
    }
    let literal =
        indexed || (mode.is_some() && !lines.first().is_some_and(|s| s.starts_with("@@")));
    let path = paths::resolve(old.as_deref(), new.as_deref(), git)?;
    Ok(Section {
        path,
        change,
        literal,
    })
}

#[derive(Clone)]
struct Op<'a> {
    kind: char,
    text: &'a str,
    no_newline: bool,
}

struct Hunk<'a> {
    hint: Option<usize>,
    ranges: Option<[[usize; 2]; 2]>,
    ops: Vec<Op<'a>>,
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

impl<'a> Hunk<'a> {
    fn read(lines: &mut &[&'a str], recount: bool, create: bool) -> Result<Self, PatchError> {
        let header = take(lines)?;
        let mut hint = None;
        let mut ranges = None;
        let mut counts = None;
        if header != "@@" {
            let (old, new) = header
                .strip_prefix("@@ -")
                .and_then(|s| s.split_once(" @@"))
                .and_then(|(ranges, _)| ranges.split_once(" +"))
                .ok_or(Invalid("bad hunk header"))?;
            if recount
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
            if recount && create && removed != 0 {
                return Err(Invalid("new file with an old range"));
            }
            hint = Some(index);
            if !recount {
                counts = Some((removed, added));
            }
        }

        let mut ops = Vec::new();
        let mut seen = [0, 0];
        loop {
            // Counted hunks can contain literal --- and +++ rows. In a bare @@
            // hunk the next header pair is only a boundary before another @@.
            if recount
                && matches!(lines, [a, b, ..] if a.starts_with("--- ") && b.starts_with("+++ "))
                && ranges.is_some_and(|[old, new]| seen == [old[1], new[1]])
            {
                break;
            }
            match counts {
                Some((0, 0)) => break,
                None if lines.is_empty()
                    || lines[0].starts_with("@@")
                    || lines[0].starts_with("diff --git ")
                    || lines[0].is_empty()
                    || matches!(lines, [a, b, h, ..] if a.starts_with("--- ") && b.starts_with("+++ ") && h.starts_with("@@")) =>
                {
                    break
                }
                _ => {}
            }
            let row = take(lines)?;
            if recount && row.starts_with("++") && !row.starts_with("+++") {
                return Err(Invalid("ambiguous addition"));
            }
            let kind = match row.as_bytes().first() {
                Some(&prefix @ (b' ' | b'+' | b'-')) => char::from(prefix),
                _ => return Err(Invalid("expected a hunk row")),
            };
            if let Some((old, new)) = &mut counts {
                let error = Invalid("hunk count mismatch");
                *old = old
                    .checked_sub(usize::from(kind != '+'))
                    .ok_or(error.clone())?;
                *new = new.checked_sub(usize::from(kind != '-')).ok_or(error)?;
            }
            let no_newline = lines.first() == Some(&"\\ No newline at end of file");
            seen[0] += usize::from(kind != '+');
            seen[1] += usize::from(kind != '-');
            if no_newline {
                take(lines)?;
            }
            ops.push(Op {
                kind,
                text: &row[1..],
                no_newline,
            });
        }
        if !ops.iter().any(|op| op.kind != ' ') {
            return Err(Invalid("hunk without changes"));
        }
        Ok(Self { hint, ranges, ops })
    }

    // Retry only a single -...+... replacement, never a sequence of edits.
    // Discard the line-number hint as well as the stale context so the old
    // block must identify exactly one place in the entire file.
    fn recover(&self, source: &[Row<'_>], path: &str) -> Result<(Self, usize), PatchError> {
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
        let mut context: std::collections::HashSet<_> = self
            .ops
            .iter()
            .filter(|op| op.kind == ' ')
            .flat_map(|op| op.text.split(words))
            .filter(|s| !s.is_empty())
            .collect();
        for word in source.iter().flat_map(|row| row.text.split(words)) {
            context.remove(word);
        }
        if after
            .iter()
            .flat_map(|op| op.text.split(words))
            .any(|word| context.contains(word))
        {
            return Err(missing());
        }
        let mut replacement = Self {
            hint: None,
            ranges: None,
            ops: edit.to_vec(),
        };
        let start = replacement.locate(source, 0, path)?;
        if source[start + removed - 1].end.is_empty() {
            replacement.ops[last - first].no_newline = true;
        }
        Ok((replacement, start))
    }

    fn locate(&self, source: &[Row<'_>], cursor: usize, path: &str) -> Result<usize, PatchError> {
        let original: Vec<_> = self.ops.iter().filter(|op| op.kind != '+').collect();
        let missing = || PatchError::NoMatch(path.to_owned());
        if original.is_empty() {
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
        let mut candidates = source[cursor..]
            .windows(original.len())
            .enumerate()
            .filter(|(_, rows)| matches(rows));
        let (offset, _) = candidates.next().ok_or_else(missing)?;
        if candidates.next().is_some() {
            return Err(PatchError::Ambiguous(path.to_owned()));
        }
        Ok(cursor + offset)
    }
}

fn replay(
    original: &str,
    hunks: &[Hunk<'_>],
    path: &str,
    mode: Mode,
    trace: Option<&mut Trace>,
) -> Result<String, PatchError> {
    // Git's index line marks even an LF-only insertion as literal file data.
    // Without it, let model patches inherit each source line's terminator.
    let anchored = matches!(mode, Mode::Anchored | Mode::AnchoredLiteral);
    let literal_cr = matches!(mode, Mode::Literal | Mode::AnchoredLiteral)
        || hunks
            .iter()
            .flat_map(|h| &h.ops)
            .any(|op| op.text.contains('\r'));
    let keep_bom = anchored
        && original.starts_with('\u{feff}')
        && !hunks
            .iter()
            .flat_map(|h| &h.ops)
            .any(|op| op.text.starts_with('\u{feff}'));
    let original = if keep_bom { &original[3..] } else { original };
    let source = rows(original, literal_cr);
    let comments = mode == Mode::Anchored && !literal_cr && anchored::allow_comments(original);
    let ordered;
    let hunks = if anchored {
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
    for hunk in hunks {
        let recovered;
        let (hunk, start) = if anchored {
            (hunk, hunk.hint.ok_or(Invalid("missing source range"))?)
        } else {
            match hunk.locate(&source, cursor, path) {
                Ok(start) => (hunk, start),
                Err(PatchError::NoMatch(_))
                    if mode == Mode::Recover && hunks.len() == 1 && !literal_cr =>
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
                    if !result.is_empty() && !result.ends_with(['\n', '\r']) {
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
