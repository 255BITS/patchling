# Changelog

## [0.4.2] — 2027-01-02 (unreleased)

- **`smartapply` no longer throws away a correct repair if the diff deletes a line that the file never had.** Models sometimes invent a line inside a block that they replace. The check on repairs wanted that line to disappear, so it refused every reply. It now accepts a repair that is exactly the result of the diff without that line. The line has to stand between two deleted lines that are neighbors in the file, nothing in the file may resemble it, and the rest of its hunk has to fit in exactly one place. Two invented lines are still refused, and so is the edit without a model.
- The [real repository benchmark](benchmark/repos/README.md) has its first measured results. Its edit check lets Git decide about a deleted line that no file has.

## [0.4.1] — 2027-01-02

- `smartapply` and `applyPartial` accept blank context lines past the end of the file in every hunk, as `applyAnchored` and `applyDiff` do. They used to refuse a hunk with two insertions as `no_match`, or ask the model. `applyPartial` reports the method `context`. `applyPatchToFile` accepts such lines too.
- Test infrastructure: the hermetic env scrub in `test/setup.js` no longer deletes `PATCHLING_PY_SOURCE` and `PATCHLING_PYTHON`. Those variables select the Python checkout and interpreter for the mixed-language cache tests (see `CACHE_PROTOCOL.md`); scrubbing them made the tests skip unconditionally under `npm test`, so the documented opt-in could never run. They are harness selectors, not patchling configuration, and every other `PATCHLING_*`/`GPTDIFF_*` variable is still scrubbed.

## [0.4.0] — 2027-01-01

**Update if you apply model replies. A diff could overwrite the file that it was meant to change.** Every earlier version that we checked did this, without an error, if the reply had the file name in backticks on the line directly above the diff. The other changes stop more edits that were lost, or that landed in the wrong place, and were reported as applied.

**Check before you update:** a key from the environment no longer reaches a `callLlm` of your own, and some replies that used to pass are now refused.

- **Added `applyPartial(diff, files)`, which applies each hunk that fits and reports on every one.** It works offline. A report has the status, the method, the line, the distance from the declared line, other possible places, rewritten names and a stable reason. Every edit in the reply has a report, also outside the code fences. One that names another file is never applied to the only file of the map. The refused hunks come back as a patch, ready for a model or a person. `accept` selects the methods, for example `['whitespace']`. Python has the same function as `apply_partial`. [When to use it](README.md#which-function-to-call)
- `smartapply` and `smartapplyDetailed` accept `localOnly: true`, which never asks a model. An edit that no local step can place is refused as `no_match` or `ambiguous`.
- **A key from the environment or `setEnv` is no longer passed to a client of your own.** `callLlm` in `generateDiff`, `filterRelevant`, `callLlmForDiff` and `callLlmForApply` gets `apiKey` only if you pass one. The exported `callLlm` now looks up `PATCHLING_LLM_API_KEY` itself, so a wrapper around it keeps working, unless it sets `fetchImpl`. Then pass the key yourself.
- **`applyDiff` and `smartapply` refuse edits that they used to report as applied:**
  - A hunk whose old lines occur more than once if its line number names none of these places. It used to edit the nearest one. `smartapply` asks the model, which can cost money, or refuses with `anchoredContext`.
  - An insertion that is already there, for example with context on one side only, or on both sides where the file still fits the hunk. It used to be added again. `smartapply` reports `ambiguous` and makes no request, also for a replacement whose result is already there. Rust's `apply_diff` and `smartapply` refuse an insertion with context on one side too. An insertion without any unchanged line is still added again.
- **All functions in JavaScript, Python and Rust refuse [incomplete replies](docs/executor-contract.md#incomplete-replies) as `invalid_patch`:**
  - A patch that stops in the middle of an edit: a diff fence that is never closed, or a last hunk that has no change left, or that ends in a `+` or `-` line and does not lack the same number of old and new lines. Most miscounted patches still apply. One is refused if its last hunk ends in a `+` or `-` line and its header counts one added line too many.
  - A whole-file block for an existing file with a line in place of code, such as `// ... rest of the file unchanged ...`, `// existing imports` or a bare `...`. It used to replace the file.
- **A diff below a path in backticks no longer replaces the file with the text of the diff.** This happened when the path stood alone on the line above a `` ```diff `` fence, and it was reported as a success. The diff is now applied. If comments or an `Index:` line stand above it in a fence for another language, it is refused. If the line and the file headers name different files, the reply is refused as `invalid_patch`. Only a `.diff`, `.patch` or `.rej` file can get a diff as its text. In Rust too. [The rules](docs/executor-contract.md#a-path-above-a-diff)
- A hunk without file headers edits the file that the line above it names, in every function. `smartapply` and `applyDiff` used to return the files unchanged without an error. They also applied a hunk below the name of a second file to the first file. Without a usable name, or below a sentence about another file, the hunk is refused as `invalid_patch`. In `applyPartial` a hunk without a name still belongs to the only file of the map.
- `smartapply` and `applyDiff` refuse a reply that has edits beside the patch: a hunk above the first file header, changed rows without `@@` outside the fences, or added or removed rows below the name of a file. They used to ignore them and report success. The output of a test in a code fence above the patch is no longer taken for an edit. Rust's `apply_diff` and `smartapply` refuse a reply whose only edit is in a fence without a path. They used to return the files unchanged.
- A `+++ b/other` line below a complete hunk starts an edit of that file. It used to be inserted as a line of code.
- `smartapply` and `applyPartial` refuse more edits that fit the wrong place:
  - The diff quotes [another function](docs/alternatives.md#context-from-another-function) that is in the file, above the place. Some of these edits still go through, for example if the diff also quotes the class around both functions.
  - The line next to an insertion has changed, so that the order of the two is unclear.
- `smartapply` and `applyDiff` refuse numbered hunks that are out of order. They could edit a later copy of the same lines.
- **Line endings in a patch no longer matter if every line of the file ends the same way.** Hunks can mix LF and CRLF, and added lines get the ending of the file. `applyAnchored` and `applyDiff` used to refuse such patches, and `smartapply` could add LF lines to a CRLF file. One case remains: an insertion without any unchanged line, in a Git patch with an `index` line, keeps the line ending of the patch. Files with mixed endings keep the [stricter rule](docs/executor-contract.md).
- `applyAnchored` and `applyDiff` accept blank context lines past the end of the file, which models copy from the prompt. A plan reports the method `trailing_blank`.
- A line inserted at the top of a file goes below its byte order mark.
- `smartapply` follows a renamed name only if the old lines at that place show it. It looks at each use on its own, so a key, a keyword argument or a property can keep the old name. One stale context line no longer renames correct new lines, and an insertion below a renamed line no longer lands above it. More edits of renamed code apply without a model. If the lines do not settle a name, the model is asked.
- `smartapply` accepts a model reply that follows a renamed name, and refuses one with the old name where the file settles the new one.
- `smartapply` asks the model if the line number names another place that resembles the old lines. It used to edit the copy that fits.
- `smartapply` reports `missing_file` for an edit of a file that is not in the map. It used to ask the model.
- With `anchoredContext`, an end-of-file marker on an added line no longer selects the last of several copies.
- `node benchmark/stale.js` applies edits to code that has changed since and counts right, refused and wrong results. CI fails if more go wrong.
- `benchmark/differential.py` also compares `smartapply` in JavaScript and Python on the generated patches, which now include edits of renamed and copied code.
- The Rust crate is on [crates.io](https://crates.io/crates/patchling). Install it with `cargo add patchling`.
- The README, patchling.app and the package description now lead with offline patch application and a [comparison with alternatives](docs/alternatives.md). `smartapply` with an empty `apiKey` is documented as a supported local mode.
- Added a [real repository benchmark](benchmark/repos/README.md): 12 tasks scored by each project's own tests in a container.
- Save the ID of an OpenAI background proposal before the first poll with `openAIBackground.onAccepted` in JavaScript or `openai_background_with_checkpoint` in Rust. Read it again later with `reconnectOpenAIDiff` or `reconnect_openai_background`, which only send GET requests.
- [patchling.app](https://patchling.app/#nanoodle) shows how nanoodle turns a sentence into a rewired workflow.

## [0.3.7] — 2027-01-01

- Added [use cases with screenshots](docs/use-cases.md): moving water, floor tiles and firelight, each trained from one sentence.
- The [runtime guide](https://patchling.app/#get) links to optional paid integration help for JavaScript and Python.
- Local refusals carry a stable `code` and `path`. `applyAnchored` and `planAnchored` throw the exported `PatchError`. Detailed file results and Rust's `PatchError` report the same codes as the Python package, checked by a common test fixture.
- Unnumbered hunks no longer pick the first of several copies. A `*** End of File` line or a `@@` label can select one. A label must single out one copy in the indented block below it. Only the changed lines have to be in that block, not the context around them. If no indented block follows, as in an INI file, it must single out one copy anywhere below it. Otherwise the edit is refused. Applying the same labelled patch twice therefore no longer edits the next class.
- **`applyDiff` and `smartapply` refuse a hunk whose `\ No newline at end of file` line contradicts its line number or label.** If the old rows occur more than once, the line number or label must select the copy at the end of the file. Version 0.3.6 ignored the marker and edited the copy nearest to the line number. For such a hunk `smartapply` now asks the model, which can cost money, or fails without a key. With `anchoredContext` it makes no request and refuses if the line number names another copy. Before, it edited the last copy. If the line number names no copy, it still does, with the status `adapted`. `applyAnchored` and `planAnchored` still go by the marker.
- A `\ No newline at end of file` line below the last old row no longer removes the final newline of a file that has one, unless the patch adds that row back unchanged.
- Every applier refuses a new file whose hunk has text but no `+` rows. `smartapply` used to create an empty file.
- Mail signatures, `diff -ru` separators and commit text around a patch are no longer read as edits. GNU epoch timestamps mark created and deleted files.
- `smartapply` with `anchoredContext` refuses a reply without a readable edit instead of returning the files unchanged. All appliers refuse an edit left outside the diff fences, a raw patch mixed with SEARCH/REPLACE blocks and a hunk cut off before its changes.
- Invented index hashes, `new file mode` above ordinary `--- a/x` headers and notes above the first hunk no longer stop an otherwise valid patch.
- Paths such as `app/[id]/page.tsx` work above code fences and SEARCH blocks without backticks. If the line above an unused fence looks like a path that cannot be read, such as `app/my page.tsx`, a reply with other edits is refused. That file used to be skipped without an error. A whole file next to a patch is refused too.
- Anchored matching refuses an insertion with context on one side, or with blank lines at its ends, if the lines are already there. It used to add them again. The same goes for a replacement that keeps its old lines.
- Anchored matching accepts a Git diff that adds text to an existing empty file.
- A code fence without a path below a whole-file or SEARCH/REPLACE block is refused by every function. JavaScript and Python used to cut a Markdown file off at the end of its first inner fence.
- A deletion without hunks below a `diff --git` line removes only an empty file.
- `smartapply` with `anchoredContext` refuses an ambiguous hunk, as in Python. It used to continue with looser matchers or a model call.
- The three runtimes agree on a second `+++ /dev/null` line, text after a tab in a `diff --git` line, several byte order marks, a delete character in a path and a patch in a nested `` ```python `` fence.
- JavaScript ignores a carriage return at the end of a line between a file header and its first hunk even if that line starts with a space, as Python and Rust do. It used to refuse the hunk for a CRLF file.
- Anchored matching refuses a `diff --git` section that holds neither a hunk nor Git metadata, only other text.
- Rust reads an `index` line that ends in two carriage returns like JavaScript and Python.
- Symbolic link and submodule patches are refused. So are paths into a `.git` directory.
- JavaScript and Rust matching stays fast with stale context, many hunks, SEARCH/REPLACE blocks and repetitive files. A large hunk with a stale row no longer overflows the call stack before the repair request. In JavaScript, a context line over 1024 characters, not counting spaces, must now match the file exactly apart from whitespace and trailing semicolons. It can no longer teach a rename or place an insertion through similarity.
- Rust adds `changes`, which returns only the files an edit writes or deletes. The crate declares Rust 1.90 as its minimum version.
- `benchmark/speed.py` times the anchored executor in JavaScript, Python and Rust on the same patches.
- `benchmark/differential.py` compares the JavaScript, Python and Rust executors on every fixture and on generated patches.
- Added one reference for the [executor contract](docs/executor-contract.md) and a table of matching functions in the three languages. The npm package includes the reference. Every JavaScript example in the README now runs on its own.

## [0.3.6] — 2026-12-16

- Preview partial proposals offline with `planAnchored` in JavaScript and `plan_anchored` in Rust. Inspect update decisions and staged text separately from complete files.
- Added `applyAnchored` in JavaScript and `apply_anchored` in Rust. Replay uniquely anchored hunks with bad counts, keep omitted standalone comments and skip proven postimages offline. JavaScript smart application can opt in with `anchoredContext: true`.
- Added optional OpenAI background proposals to JavaScript `generateDiff` and Rust `model::openai_background_completion`. Choose the default polling window or a two-hour or eight-hour target. Filtering, repair and NanoGPT defaults are unchanged.
- Added `planSourceFilter` in JavaScript and `sources::plan_source_filter` in Rust. Skip relevance requests for pinned files and files too large to fit alongside them.
- Added local source budgets with `selectSources` in JavaScript and `sources::select_sources` in Rust. Pin required files, keep uncertain answers and fit whole files by relevance score without another request.
- Added opt-in OpenAI Decisions file scores to JavaScript and Rust. JavaScript shares cached scores with Python and can change the threshold offline.
- Added `openAIOptions` for direct OpenAI calls in JavaScript and independent `reasoningEffort` settings for generation and repair.
- Added Rust HTTP helpers for direct OpenAI, reasoning effort, output limits and timeouts. The example supports `--live --openai`. NanoGPT remains the default in both runtimes.

## [0.3.5] — 2026-12-13

- Switched the generation, repair and filter defaults to `tencent/hy4-flash`. Explicit model choices still take precedence. The playground includes Qwen4 35B A3B and Inkling 2 Mini presets. The Rust example follows the same default.
- Relevance checks request `none` for Hy4 Flash and both MiMo 2.6 models. Cached decisions stay separate by model and reasoning effort.
- Direct OpenAI GPT-6 requests omit temperature and use `max_completion_tokens` for output limits.
- The review element inherits the host typeface and supports CSS variables for its controls. The playground and standalone sandbox now share the same light and dark themes.

## [0.3.4] — 2026-12-12

- A disk cache opened with a relative path stays in the original working directory. Saving after switching projects no longer redirects the write.
- The built-in client stops before sending an unauthenticated prompt. Passing an empty `apiKey` disables the configured key for that call. Local matches need no key.
- Generation and repair reject incomplete replies, canceled requests, tool calls and missing assistant text. Review examples reject unknown arguments before making requests.
- The Rust HTTP client also rejects tool calls and refusals paired with a `stop` reason. The example explains how to recover from an incomplete response or account error.
- Failed repairs stop late streaming tokens. `smartapplyDetailed` stops new requests after HTTP 401, 402 or 403 and still returns independent local edits.
- Local matching preserves an explicit identifier replacement when nearby context suggests the reverse rename. A missing old-file marker can be recovered from paired paths and a hunk.
- Run `node benchmark/rescued/run.js --reference` to replay the historical engine and its matching responses from local Git history.
- Browser bundles load without Node shims for the optional disk cache. The React, element and core imports work with esbuild's browser platform.
- Relevance checks stop sending files on HTTP 401, 402 or 403. The result records `rejectedStatus` and keeps unchecked files marked as uncertain. The playground stops before generation on rejection or entirely uncertain answers. A clear empty selection uses the goal alone.
- The JavaScript filter keeps every included filename in its result, including a file named `__proto__`.
- `transform` accepts an overall cancellation signal. The review adapters clear incomplete streams on failure and discard a pending preview when the key or endpoint changes.
- The playground separates recorded samples from live requests, preserves drafts across samples and supports stopping a run. The local sandbox applies the diff you reviewed.
- A canceled or incomplete OAuth callback can be retried. A key change or sign-out invalidates a pending exchange. The playground also honors changes made in another tab while the user is at NanoGPT.
- Model repair validation rejects missing additions and deletions in unaligned hunks. Fence cleanup preserves single-token opening lines and embedded Markdown examples.

## [0.3.3] — 2026-12-12

- Generation and repair default to `xiaomi/mimo-v2.6-flash`. Set `PATCHLING_MODEL` to keep your previous choice. The generation prompt now includes a valid Git hunk. Markdown fences in hunk context and literal carriage returns survive extraction.
- The relevance filter requests `none` for MiMo 2.6 Flash and Pro and `low` for other models. Override with `reasoningEffort` or pass `null` to omit it. Python and Node share cache entries for matching effective settings.
- Stale deletion hunks and conflicting file creations fail before model repair. The parser handles ordered Add, Update and Delete directives and Git-quoted filenames. Conflicting headers, unsupported file renames and binary patches can now raise `SyntaxError` in `parseDiffPerFile`.
- Full-file repairs preserve indentation, blank lines and the final newline in the returned code.
- A source-only [Rust crate](rust/README.md) now supports local patch application, opt-in recovery of unique replacements with stale context, injected completions and optional HTTP generation. Its tests use the same exact-output fixtures as the JavaScript and Python libraries. Rust stays outside the npm tarball.

- `smartapply` now throws `SmartApplyError` as soon as a model rewrite fails
  validation, including when a deterministic replay could recover the change.
  This matches Python. A rewrite that collapses a nonblank file also fails.

- Diff generation and model-backed apply use the same prompt contract in Python
  and JavaScript. Diff, apply and relevance requests repeat system instructions
  for the listed Gemini families. The relevance cache uses prompt version 4 so
  decisions made with the old model-name matching rule are recomputed.
- **Environment variables are now named `PATCHLING_` instead of `GPTDIFF_`**
  (`PATCHLING_MODEL`, `PATCHLING_LLM_BASE_URL`, `PATCHLING_LLM_API_KEY`,
  `PATCHLING_FILTER_MODEL`, `PATCHLING_SMARTAPPLY_MODEL`,
  `PATCHLING_LIVE`, …), matching patchling-py. The `GPTDIFF_` spellings keep
  working as legacy aliases: each is consulted when its `PATCHLING_` name is
  unset, and `PATCHLING_` always wins when both are set.

## [0.3.2] — Unreleased

Reject incomplete OpenAI-compatible completions and preserve concurrent disk-cache writes. This version prepares the fixes merged in #16 for a future npm release; it has not been published.

### Behavior changes

- **Incomplete completions reject.** A stream must end with `[DONE]` or a recognized successful terminal finish reason. EOF without either, or `finish_reason: length` / `content_filter`, rejects with an error named `IncompleteCompletionError`; length/filter failures also reject on the non-streaming path. Callers that previously accepted partial output now receive an error. `onToken` may already have delivered partial text: commit file changes only after the completion promise resolves. Partial streams are not automatically retried. Reader cleanup cannot delay the result or original error.
- **Disk-cache flushes merge only locally changed records under a shared Node/Python lock protocol.** The cache remains `{ version: 1, entries }` with unchanged keys and records. A persistent `<absolute-cache-path>.lock/` directory coordinates upgraded writers; lock acquisition waits at most two seconds apart from filesystem-call latency. A failed direct Node `flush()` rejects and keeps unsaved entries retryable; `filterRelevant` logs cache failures and continues. Browser and memory-only caches are unchanged. See [cache coordination and recovery](CACHE_PROTOCOL.md).
- **Mixed-version writers still need separate cache files.** Published npm `patchling <=0.3.1` and Python `patchling <=0.9.4` ignore the claims and can overwrite newer entries. While any older writer remains active, use a separate cache file for upgraded clients or disable disk caching. Stop processes using the old file before copying it to another path. Merging this version does not upgrade installed npm clients.

### Repository-only changes

- The homepage captures its mode and model choices at run start. Model catalogs retry after temporary failures and discard stale responses when credentials change; credential changes also clear rendered picker choices.
- Offline regressions cover completion termination and cancellation, cache contention/recovery and independent Node/Python writers, and homepage run/catalog state. The version bump does not publish npm or deploy the website.

## [0.3.1] — 2026-10-31

Published on npm from `b8b7936a2f38f0e3536f29206c3b0b29ba1a57a2`, including stricter UTF-8 tail handling, a guard against Python-style option names in `filterRelevant`, typed `SmartApplyError` refusals, patched Node runtime requirements, and the replacement default model. The default-model-only reference in draft #15 is not the published tarball and remains marked **NOT FOR MERGE**.

### Behavior changes

- **`filterRelevant` now throws on snake_case options.** Passing any patchling-py keyword spelling (`on_binary`, `on_oversize`, `max_bytes`, `max_tokens`, `max_output_tokens`, `api_key`, `base_url`, `call_llm`, `on_decision`, `reasoning_effort`, `retry_base_ms`, `skip_patterns`, `max_attempts`, `retry_backoff`, `sleep`) throws a `TypeError` before any model call, naming the camelCase option to use (`skip_patterns` → `ignore`, `max_attempts: n` → `retries: n - 1`, `retry_backoff: s` → `retryBaseMs: s * 1000`; `sleep` is not supported). In 0.3.0 these keys were silently ignored, so `{ on_binary: 'include' }` quietly fell back to the default `exclude`. Code that passed such keys and relied on the defaults will now fail loudly. The guard is not configurable (the `SNAKE_CASE_OPTIONS` map lives in `src/filter.js` and is not re-exported from the package root).
- **A truncated UTF-8 tail keeps its valid prefix at any file length.** In 0.3.0 an incomplete trailing sequence was tolerated only when the buffer was exactly 8192 bytes; any other length took the binary path. Now a file that ends in a legal partial character is text with the partial character dropped (`0x61 0xC3` and `0x61 0xE0 0xA0` are `"a"`). Tails that can never become a legal character stay binary (`0x61 0xE0 0x80`, `0x61 0xED 0xA0`, `0x61 0xF0 0x80`, `0x61 0xF4 0x90`; leads C0, C1, F5-FF). Some short files that 0.3.0 skipped as binary are now sent to the decision model.
- **`smartapply` refusals throw `SmartApplyError` instead of a plain `Error`.** When smartapply refuses a model rewrite (it changed lines the diff did not add or remove, and the edit could not be replayed from the `+`/`-` lines), the thrown object is now a `SmartApplyError`, exported from the package root and matching patchling-py. What changed: the error's class and constructor (`err.constructor === SmartApplyError`, `instanceof SmartApplyError` is true; it is still `instanceof Error`), `err.name` (`'SmartApplyError'`, was `'Error'`), and therefore how it prints (`String(err)` and the first line of `err.stack` read `SmartApplyError: smartapply: refusing to write …` instead of `Error: …`). Code that checks `err.name === 'Error'`, `err.constructor === Error`, or snapshots the printed error will see the difference. What did not change: the message text (`smartapply: refusing to write "<path>": the model changed lines the diff did not add or remove`, so matching on `err.message` keeps working), when a refusal happens, and provider/LLM errors, which still propagate as the original error object and are never wrapped.

- **Default model is now `deepseek/deepseek-v4.1-flash-1017`.** The 0.3.0 default, `xiaomi/mimo-v2.5-pro-ultraspeed`, has been retired by NanoGPT and returns HTTP 410, so requests to that model failed when `GPTDIFF_MODEL` was unset and no `model` was passed. This affected `generateDiff` and model-backed `smartapply` calls. Deterministic edits and file deletions made no model request. `DEFAULT_MODEL` (and its `.d.ts` literal type) is now `deepseek/deepseek-v4.1-flash-1017`, the October 17, 2026 snapshot of DeepSeek V4.1 Flash as listed on NanoGPT ($0.10 / $0.60 per 1M input / output tokens, 1M context). NanoGPT lists no non-Flash V4.1 model. patchling-py uses the same default. Calls that pass `model` or set `GPTDIFF_MODEL` are unchanged. The `filterRelevant` default (`xiaomi/mimo-v2.6-flash`) is unchanged. The verified catalog snapshot (`test/fixtures/demo-models.json`) adds the new id and was re-checked on 2026-10-21.

### Docs and tests

- README documents the snake_case guard and the UTF-8 tail rule; `filter.d.ts` JSDoc updated to match.
- New regression tests: ignored binaries are excluded before decode (already 0.3.0 behavior, now covered), exhaustive UTF-8 tail test, snake_case option tests, release-check tests that read tags (CI now fetches full history).
- Repo-only (not in the npm tarball): `docs/deploy.md` and `scripts/check-pages-settings.mjs` for the Cloudflare Pages site, and refreshed demo model choices on the patchling.app landing page.

## [0.3.0] — 2026-10-12

Adds the NanoGPT relevance filter (decision model per file) and the follow-up fixes from review.

### smartapply

- Refuse to write a model rewrite that copies a diff's stale context or edits any line the diff did not add or remove. When the context is wrong, replay only the `+`/`-` lines, and throw instead of guessing when those lines cannot be anchored.
- Count a uniform indentation shift, and a hunk that matches somewhere other than its `@@` line, as context. A free function in the diff can land on the indented method it actually describes (`hard_moved_block`) without the intent guard discarding the file. Deleting an unrelated line, or returning an empty file, is still a violation.
- Rewrite a diff's renamed identifiers onto the names the file already uses, so `raise KeyError(user_id)` lands as `raise KeyError(uid)` inside `fetch_user_record(uid, db)` without a model call.
- NanoGPT cases, including the `hard_*` set, live in `test/fixtures/smartapply-live-cases.json` and run with `npm run test:live:llm` (`LIVE_LLM=1`). Mocked-LLM coverage keeps `npm test` offline.

### Applying diffs

- `applyPatchToFile` no longer applies a hunk cleanly when the result would be wrong: ambiguous `++` body lines fall back to the model, and a final `\ No newline` add that only restates the last kept line is collapsed when the hunk header agrees.
- Preserve a file's trailing-newline state, including a last line that loses its newline.

### API

- `filterRelevant` validates the whole file as UTF-8. Invalid bytes past the first 8192, including `0xff` before a later tail, are binary; an include keeps those original bytes. A leading UTF-8 BOM is preserved in the decoded text, the token count, and the cache key. Message content that is not a string fails open and is not cached. A quoted `yes` or `no` followed by a reason is that decision.
- `filterRelevant(files, task, opts)` asks a cheap model, per file, whether that file is relevant to the task. The default model is `xiaomi/mimo-v2.6-flash` (`GPTDIFF_FILTER_MODEL`), with concurrency 8. `onOversize` and `onBinary` are `include`, `exclude`, or `truncate` (defaults `truncate` and `exclude`). `maxBytes` (200000) and `maxTokens` (12000, `ceil(code points / 4)`) cap what is sent; `0` disables either limit. A truncated `yes` still forwards the original file, and the cut stays on a code-point boundary. The completion cap is 1024 and the call sends `reasoning_effort: low`. A 4xx that names that parameter is retried once without it. An empty answer, and any answer that is not a leading standalone yes/no, fails open and is not cached. Timeouts, HTTP 5xx, and billing-reservation errors are retried with backoff. Lockfiles and generated files are skipped unless `ignore` is turned off or replaced (case-insensitive; the canonical list is `DEFAULT_IGNORE_PATTERNS`). Prompt version is 3. The cache key hashes prompt version, model, output-token limit, the reasoning effort actually sent, task, path, mode (`full`, `truncated`, or `binary`), the preview note, and the body that was sent. Each field is length-prefixed as `byteLength:utf8\n`. A lookup tries the configured effort, then the empty effort used when that parameter was rejected. Each path is classified on its own. A cache read or write error is logged and does not abort the run. Cache-key hashing uses Web Crypto, and on Node 18 (where `crypto` is not a global) the `webcrypto` export of `node:crypto`. `failedOpen` on each decision, and the `failedOpen` count on the result, include malformed answers. Decisions use camelCase: `promptTokens`, `completionTokens`, `skippedReason` (`binary`, `oversize`, `truncated`, `ignored`). `buildEnvironment(files, { decisions })` keeps only the `yes` files for `generateDiff`.
- Renamed the package from `gptdiff-js` to `patchling` (npm name `patchling`; an intermediate publish used `gptdiff`).
- `generateDiff` and `smartapply` stream tokens through `opts.onToken`. `generateDiff` reports token usage through `opts.onUsage`.
- Ship JSDoc-generated `.d.ts` files, with `types` conditions on the package exports.
- `prepublishOnly` runs the test suite. README install docs and repository URLs point at the patchling repo and [patchling.app](https://patchling.app).

### Site

- `patchling.app` landing page: in-browser playground (canned demo and live NanoGPT), model picker, and Open Graph card.
- The playground can run `filterRelevant` before the diff: a toggle, a decision-model picker (default `xiaomi/mimo-v2.6-flash`), and a per-file yes/no view (reasons, tokens, binary, oversize, and ignored skips, truncated previews). Bundled sample projects exercise it without leaving the page. Switching scenario or editing a file cancels the in-flight run so its result cannot overwrite the new files. Classifier cost uses the model and rates from the start of the run; usage that has only `total_tokens` is shown as cost unknown.

- README links that 404'd after the repo rename now point at patchling.app and the Python package.

### CI

- Test on Node 18, 20, and 22, plus the deterministic apply benchmark.
- A pushed `vX.Y.Z` tag fails the workflow when it is not `package.json`'s version.
- On `main`, `package.json` must match the latest `vX.Y.Z` tag, or be newer and have an unreleased changelog entry for that version.
