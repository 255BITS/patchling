# Patchling for Rust

Apply an edit to a snapshot of UTF-8 files. Inspect the new snapshot, run your
checks and decide whether to keep it. The local applier has no runtime
dependencies and makes no network requests or filesystem writes.

This crate lives in the Patchling source tree. It was tested with Rust 1.96. Use a local path dependency
pointing to this directory in your project's `Cargo.toml`.

```toml
[dependencies]
patchling = { path = "../patchling/rust" }
```

## Try it without a key

From this directory, run `cargo run --example apply`. The [example](examples/apply.rs)
changes the page size in a book catalog and its README, checks that the config
keeps its CRLF line endings and shows which stale edits can be recovered.

```rust
use patchling::{apply_diff, Files, PatchError};

fn main() -> Result<(), PatchError> {
    let files = Files::from([("catalog.toml".into(), "page_size = 10\n".into())]);
    let patch = "--- a/catalog.toml\n+++ b/catalog.toml\n@@ -1 +1 @@\n-page_size = 10\n+page_size = 20\n";
    let updated = apply_diff(patch, &files)?;
    assert_eq!(updated["catalog.toml"], "page_size = 20\n");
    assert_eq!(files["catalog.toml"], "page_size = 10\n");
    Ok(())
}
```

To propose an edit from a goal, see [model configuration and generation](MODELS.md).
The caller supplies a completion function or enables the optional `http` feature.
Generation and application are separate steps. Review model proposals before
applying them, especially whole-file replacements and explicit deletions.

## What the applier accepts

`Files` is a `BTreeMap<String, String>`. `apply_diff(&str, &Files)` returns
`Result<Files, PatchError>`. Repeated edits read earlier results. One error
discards the full proposal. The original map stays unchanged.

| Format | Behavior |
| --- | --- |
| Unified diff | Accepts Git and plain file headers. Counts must match the hunk. A stale line number is recoverable when the old lines match in exactly one remaining location. Insertions without context need a valid coordinate. |
| File operations | An explicit create can fill an empty file. Recreating identical content or deleting an absent file is a no-op. Creating over different populated content fails. Deletion hunks must account for the entire original, including terminators for indexed Git patches. A standalone `+++ /dev/null` file header pair without hunks explicitly removes the target. |
| Patch envelopes | `*** Begin Patch` accepts `Add File`, `Update File` and `Delete File` through `*** End Patch`. An add uses `+` rows. A delete has no body and removes the named file unconditionally. |
| Aider edit blocks | A filename on its own line precedes one or more SEARCH/REPLACE blocks. Exact matches take priority over a uniform indentation shift. Ambiguous matches fail. Empty SEARCH requires an absent or empty file. A path-labelled whole-file fence replaces its entire target verbatim. |

A one-word introduction such as “Patch” before a diff fence is not a filename.
To write a diff as a literal file, put its filename in backticks on the line
before the fence.

Use project-relative slash-separated paths. Git paths can contain spaces and
quoted UTF-8 octal escapes. The parser recognizes paired Git mnemonic prefixes
and preserves literal directories under `git diff --no-prefix` when the Git
preamble repeats the same path. For standalone file headers, use the standard
`a/` and `b/` prefixes to avoid ambiguity with a directory of the same name.
Paths containing backslashes or `..` components are rejected.

Untouched lines keep their endings. LF-only model hunks inherit local line
endings. Patches with a Git index line use literal LF framing, even when
inserting a new LF-only line into a CRLF file. Explicit carriage returns in
an LF-framed hunk are file data.
Use Git's `\ No newline at end of file` marker to remove a final newline.

## Replay a saved hunk offline

Use `apply_anchored` to recount a non-indexed update hunk and locate
the old rows in order. The example has the wrong header and omits a
standalone comment. The original map remains unchanged on success or error.

```rust
use patchling::{apply_anchored, Files, PatchError};

fn main() -> Result<(), PatchError> {
    let files = Files::from([("steps".into(), "start\nready\n// Keep this note.\nold\nfinish\n".into())]);
    let diff = "--- a/steps\n+++ b/steps\n@@ -90,4 +90,5 @@\n start\n ready\n-old\n+new\n finish\n";
    let updated = apply_anchored(diff, &files)?;
    assert_eq!(updated["steps"], "start\nready\n// Keep this note.\nnew\nfinish\n");
    assert!(files["steps"].contains("old"));
    Ok(())
}
```

Every deletion must match exactly. A unique old span can include a
single gap of up to three short standalone `// ` prose comments between
exact anchors. Potential directives and multiline literals rule out that
fallback. Repeated sections see preceding edits. A unique complete
postimage between nonblank context rows can satisfy an edit already
present. Ambiguous, overlapping or crossed hunks fail the whole proposal.

This API has no provider, process or filesystem dependency. For persistent
checkpoints and validation, see the [Python CLI recovery guide](https://github.com/255BITS/patchling-py/blob/main/docs/recovery.md).

## Inspect a partial proposal

`plan_anchored` returns a snapshot with complete files and a separate
`staged` map for incomplete files. Keep both maps private. The `hunks`
records describe update decisions without the text. Section, hunk,
line and column numbers start at one. A range holds a start and row count.
Malformed patches and conflicting file operations return an error.

For `unverified_gap`, each `HunkGap` records the skipped `source` range
and `patch_row` of the next old-side row. Count all operations from one,
excluding the header and no-newline markers. `source_line` is the first
skipped line. If several alignments are possible, `gap_ambiguous` is true,
`gaps` is empty and `source_line` is `None`. The hunk stays pending.

```rust
use patchling::{plan_anchored, Files, PatchError};

fn main() -> Result<(), PatchError> {
    let files = Files::from([("labels".into(), "start\nLoad\nmenu\nLeave\nend\n".into())]);
    let diff = concat!(
        "--- a/labels\n+++ b/labels\n@@ -1,2 +1,3 @@\n start\n Load\n+Save\n",
        "@@ -3,3 +4,3 @@\n menu\n-Exit\n+Quit\n end\n"
    );
    let plan = plan_anchored(diff, &files)?;
    assert_eq!(plan.pending, ["labels"]);
    assert_eq!(plan.files, files);
    assert_eq!(plan.hunks[1].reason, Some("deletion_mismatch"));
    assert_eq!(plan.hunks[1].source_line, Some(4));
    assert_eq!(plan.staged["labels"], "start\nLoad\nSave\nmenu\nLeave\nend\n");

    // Preview a separately reviewed one-file answer against the staged bytes.
    let answer = "--- a/labels\n+++ b/labels\n@@ -4,3 +4,3 @@\n menu\n-Leave\n+Quit\n end\n";
    let input = Files::from([("labels".into(), plan.staged["labels"].clone())]);
    let preview = plan_anchored(answer, &input)?;
    assert!(preview.pending.is_empty());
    assert_eq!(preview.files["labels"], "start\nLoad\nSave\nmenu\nQuit\nend\n");
    Ok(())
}
```

An unresolved section blocks later sections for that path. Independent
files can still finish. When a Python CLI checkpoint owns the project,
export its private input with `--resume DIR --export-pending labels --packet FILE`.
Preview the answer against its `staged_text`. Use
`--resume DIR --packet FILE --stage-correction PATCH` to check hashes
and enforce the output path before resuming.

## Recover a replacement with stale context

`smartapply(diff, &files)` first tries the same matching rules as `apply_diff`.
If surrounding lines are stale, it can retry one contiguous replacement in a
single-hunk update. The removed lines must occur exactly once in the file.
The replacement keeps local context and line endings. Review the result, since
a unique match alone cannot establish that the change is appropriate.

```rust
use patchling::{apply_diff, smartapply, Files, PatchError};

fn main() -> Result<(), PatchError> {
    let files = Files::from([("f".into(), "current\ntarget\n".into())]);
    let diff = "--- a/f\n+++ b/f\n@@\n stale\n-target\n+replacement\n";
    assert!(apply_diff(diff, &files).is_err());
    assert_eq!(smartapply(diff, &files)?["f"], "current\nreplacement\n");
    Ok(())
}
```

Recovery skips indexed Git patches, explicit carriage returns, EOF markers,
insertions, deletions, blank-only changes and ambiguous matches. It also
rejects a new identifier copied from stale context if it is absent from the
file. Rust `smartapply` never calls a model or infers identifier renames.
Python and JavaScript have additional repair strategies and model fallback.

The Rust API handles text edits in memory. Binary patches, renames and mode
changes are outside this crate's scope. Handle
`PatchError` before writing anything back to disk.

## Score a file with OpenAI Decisions

With the optional `http` feature, `OpenAIRelevance` sends one task, path and
file to GPT-6 Luna per call. Use a server-side key. This can incur charges.
Choose the files yourself and keep the original snapshot for applying edits.

```rust,no_run
# #[cfg(not(feature = "http"))]
# fn main() {}
# #[cfg(feature = "http")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use patchling::decisions::{OpenAIRelevance, DEFAULT_THRESHOLD};
    let key = std::env::var("OPENAI_API_KEY")?;
    let client = OpenAIRelevance::new(&key)?;
    let score = client.score("Change red to blue", "color.txt", "red\n")?;
    println!("Include this file? {}", score.keep(DEFAULT_THRESHOLD));
    Ok(())
}
```

The default threshold is 0.1. Refusals and malformed predicates have
`probability: None` and are kept. Handle HTTP, transport and decoding errors
before proceeding. Rust leaves batching, caching and retries to the caller.

## Fit whole files into a source budget

If you already know the pins and byte limit, `plan_source_filter` lists
the paths worth scoring before you make a request. Only supply eligible
UTF-8 text. The plan reserves space for required files and skips each
optional file that cannot fit beside them. Append one decision per
candidate to `plan.local`, then use the same files, pins and budget in
`select_sources`. The candidates may still compete for space.

```rust
use patchling::{Files, sources::{plan_source_filter, select_sources, SourceDecision}};
let files = Files::from([
    ("a".into(), "A".into()), ("b".into(), "B".into()), ("c".into(), "CC".into())
]);
let pins = ["a"];
let plan = plan_source_filter(&files, &pins, 38)?;
assert_eq!(plan.required_bytes, 19);
assert_eq!(plan.candidates, ["b"]);
let mut answers = plan.local;
for path in plan.candidates {
    // Here a caller with HTTP enabled could score this path.
    answers.push((path, SourceDecision::Yes(0.9)));
}
let selected = select_sources(&files, &answers, &pins, 38)?;
assert_eq!(selected.source_bytes, 38);
# Ok::<(), patchling::sources::SelectionError>(())
```

Check for an empty selection before generation. A new budget or changed
pins require a new plan and may require additional scores.

`select_sources` is local and works without `http`. Pass one decision for
each eligible UTF-8 text file. Pins may skip classification if you already
checked that the file may be included. When using OpenAI Decisions, call
`score.source_decision(DEFAULT_THRESHOLD)` to convert a file score and
reserve space for uncertain answers.

```rust
use patchling::{Files, model::build_environment, sources::{select_sources, SourceDecision}};
let files = Files::from([
    ("main.rs".into(), "fn main() {}".into()),
    ("lib.rs".into(), "pub mod utils;".into()),
]);
let answers = [("lib.rs", SourceDecision::Yes(0.7))];
let selection = select_sources(&files, &answers, &["main.rs"], 64)?;
let environment = build_environment(&selection.files);
assert_eq!(selection.source_bytes, environment.len() + 1);
assert!(!selection.files.contains_key("lib.rs"));
# Ok::<(), patchling::sources::SelectionError>(())
```

Pins and `Required` files come first. A pin can override `No` but cannot
override `Excluded`. Optional yes answers are ranked by decreasing score
with stable ties. Use `Yes(0.0)` for an unscored positive. Large files can
be skipped in favor of smaller ones. The byte count includes headers and
one newline per file, matching the Python CLI. `build_environment` omits
the last newline. Keep space for the task and output separately. Apply any
edits against the full original snapshot.

## Verify

Run these commands from this directory in the repository checkout. The
conformance tests read [shared fixtures](../test/fixtures/) from the parent
project. No model key is required.

```sh
cargo test --locked
cargo test --locked --all-features
cargo run --locked --example apply
cargo fmt --check
cargo clippy --locked --all-targets --all-features -- -D warnings
```
