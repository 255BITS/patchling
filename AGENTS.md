# Working on Patchling

One patch executor in three languages. It applies diffs from people or language
models to a map of text files and refuses when it is unsure. This repository
holds JavaScript (`src/`, npm package `patchling`) and Rust (`rust/`, crate
`patchling`). Python lives in [patchling-py](https://github.com/255BITS/patchling-py).

## Which function to call

- Portable and offline: `applyAnchored` / `apply_anchored`. Preview with
  `planAnchored` / `plan_anchored`. Same files or same error `code` in all three.
- Apply what fits and report on every hunk, also offline: `applyPartial` / `apply_partial`. Not in Rust.
- `applyDiff` and `smartapply` differ by language. Python `apply_diff` writes to
  disk. JavaScript and Python `smartapply` can call a paid model
  unless `localOnly` / `local_only` is set.

Read [docs/executor-contract.md](docs/executor-contract.md) before you change
parsing, matching, paths or errors. It is the only full reference. Link to it
instead of copying it.

## Source map

| Path | Role |
| --- | --- |
| `src/applydiff.js` | Unified diffs and envelopes: parse, check operations, apply, match changed context and names. `applyAnchored`, `planAnchored`, `applyDiff` |
| `src/partial.js` | `applyPartial`: one report for each hunk, built on the matchers above |
| `src/anchored.js` | Anchored matcher, labels, hunk reasons |
| `src/line-index.js` | Row index used when a patch has many hunks |
| `src/editblocks.js` | SEARCH/REPLACE and whole-file blocks |
| `src/patch-syntax.js` | `PatchError`, path rules, header and whitespace rules |
| `src/gptdiff.js` | `generateDiff`, `smartapply`, repair and its checks |
| `src/repair-window.js` | Excerpts sent for model repair |
| `src/filter.js` | Relevance filter, source budgets, cache ([protocol](CACHE_PROTOCOL.md)) |
| `src/llm.js`, `src/background.js`, `src/oauth.js` | Provider clients and sign-in |
| `src/element.js`, `src/react.js` | Review UI |
| `rust/src/lib.rs` | Rust API, errors, per-file loop |
| `rust/src/unified.rs`, `rust/src/unified/anchored.rs`, `rust/src/unified/source.rs` | Rust diffs, anchored matcher and row index |
| `rust/src/blocks.rs`, `rust/src/paths.rs` | Rust edit blocks, envelopes and paths |
| `test/fixtures/` | Cases shared by the languages |
| `benchmark/differential.py` | Compares all three executors |
| `benchmark/stale.js` | Counts right, refused and wrong edits of changed code. CI fails if more go wrong |
| `benchmark/speed.py` | Times all three executors on the same patches |
| `benchmark/repos/` | Goals from real commits, scored by each project's own tests in a container |
| `landing/` | patchling.app, deployed as is ([deploy guide](docs/deploy.md)) |

## Commands

All of these are free. Only the installs use the network. Run them from the repository root.

```sh
npm ci
npm test
npm run test:ui
node --import ./test/setup.js --test test/executor-contract.test.js
node examples/review.mjs
npm run types
cargo test --locked --all-features --manifest-path rust/Cargo.toml
cargo fmt --check --manifest-path rust/Cargo.toml
cargo clippy --locked --all-targets --all-features --manifest-path rust/Cargo.toml -- -D warnings
python benchmark/differential.py
node benchmark/stale.js
```

`npm test` takes about two minutes and needs a Git checkout with tags. The
differential test needs `python -m pip install -e ../patchling-py` first, with
that repository checked out next to this one.

## Rules for changes

- A matching change needs a shared fixture row plus JS, Python and Rust. Add the
  row to `test/fixtures/executor-contract.json`, copy the file unchanged to
  `tests/fixtures/` in patchling-py, change all three, then run the differential test.
  `test/fixtures/partial-patches.json` does the same for `applyPartial`, without Rust,
  and `test/fixtures/repair-checks.json` for what a model repair may change.
  Update the contract and the `CHANGELOG.md` of both repositories. The
  [Python commands](https://github.com/255BITS/patchling-py/blob/main/AGENTS.md#commands) are there.
- Before you add a rule, run the patch through all three. It may already be
  refused and need only a row. `python benchmark/differential.py --cases 0` checks just the fixtures.
- CI pairs pull requests by branch name. Use the same name in both repositories.
- Refuse rather than guess. Never return a wrong file as success. Never change the input map.
- Existing tests are the baseline. Do not weaken one to make a change pass.
- `src/*.d.ts` files are generated. Edit the JSDoc and run `npm run types`.
- `landing/lib/` holds copies of some `src/` files. `test/landing_lib_sync.test.js` lists them. Copy after an edit.
- The core has no runtime dependencies. Keep it that way.
- README examples run in `test/docs.test.js`. That test also checks this file.
- User-visible changes get a line under `Unreleased` in `CHANGELOG.md`.

## What costs money

These call a provider with a real key. Do not run them unless the user asks:

- `npm run test:live`, `npm run test:live:llm`, `npm run test:live:filter`
- anything with `--live`, such as `node examples/review.mjs --live`
- `node benchmark/repos/run.js run --live`, `node benchmark/models/run.js run`, and `benchmark/compare/run.js`
  with any method other than `offline`

## Never

- Publish, tag or bump the version. A merge to `main` with a new version publishes to npm.
- Commit or print an API key, or put one in a browser file.
- Send repository files to a provider to test something. Inject `callLlm` or stub `fetch`.
