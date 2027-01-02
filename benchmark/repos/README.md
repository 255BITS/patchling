# Real repository benchmark

Does a plain-English goal, turned into a patch, make a real project's own tests pass?

**One model has been measured, once.** With Patchling 0.4.1, `tencent/hy4-flash` solved 10 of 12 tasks. With version 0.4.2 the same replies solve 11 if repairs are allowed. No edit was applied wrongly. A paid run needs an explicit decision.

## Results

Measured on 2027-01-02 with Patchling 0.4.1 ([124a843](https://github.com/255BITS/patchling/commit/124a843b519bcaa094b25f1555345b15b8225a44)) and `tencent/hy4-flash`. All three modes had the same outcome in every task.

| Output limit per request | Passed | Failed | Refused | Wrong edit | No diff | Pass rate (95% interval) | Charged |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 16,384 (default) | 4 | 0 | 0 | 0 | 8 | 33% (14% to 61%) | $0.05 |
| 65,536 (the model's maximum) | 10 | 1 | 1 | 0 | 0 | 83% (55% to 95%) | $0.06 |

- **The limit decided the first run.** In 8 tasks the model used all 16,384 tokens before it finished a diff. The second run was made after seeing that. The longest reply in it took 29,490 tokens.
- **No applied edit was wrong.** Every diff that was applied matched Git's result, or changed exactly the lines it named.
- **Failed: `mistletoe-reference-semicolon`.** The model's code looks up `&amp;` in a table whose names have no `&`. Patchling applied it as written.
- **Refused: `obsohtml-integration-points`.** The diff deletes a comment line that the file does not have. Every other old line matches. The requested repair was correct and passes all 76 tests, but `smartapply` rejected it. Its check wants every deleted line to disappear from the file, even one that was never there. That was a limit of Patchling, not of the model.

Version 0.4.2 accepts that repair. A replay of the same replies gives 11 of 12 (65% to 99%) in `smartapply-repair`. The other two modes stay at 10. The report lists the repaired row to check by hand. It is exactly the result of the diff without the invented line, and Git makes the same file.

The second run was split into three groups of four tasks. The table comes from one replay of all its replies.

## Tasks

There are 12 tasks from 12 small public projects, six in Python and six in JavaScript. Each task is a real commit from December 2026. The model gets a goal in plain English and the current source files that the commit changed. In two tasks it also gets one related file. It does not see the tests or the real change.

| Task | Project | Commit | License | Files shown | Tests failing before | Tests passing after |
| --- | --- | --- | --- | ---: | ---: | ---: |
| pychord-omitted-notes | [yuma-m/pychord](https://github.com/yuma-m/pychord) | [8d56f2fd30](https://github.com/yuma-m/pychord/commit/8d56f2fd30d4a00095f5bf45d06255289a37feda), 2026-12-26 | MIT | 2 | 1 of 110 | 110 |
| babelfish-script-before-region | [subliminal-org/babelfish](https://github.com/subliminal-org/babelfish) | [abc3c180b4](https://github.com/subliminal-org/babelfish/commit/abc3c180b413a49bc1c2420a05f631d7355987b9), 2026-12-30 | BSD-3-Clause | 1 | 1 of 51 | 51 |
| mistletoe-reference-semicolon | [miyuchina/mistletoe](https://github.com/miyuchina/mistletoe) | [efa13cfe19](https://github.com/miyuchina/mistletoe/commit/efa13cfe193fae91cab8b355744f6e9d93b51f41), 2026-12-30 | MIT | 1 | 2 of 360 | 360 |
| send2trash-orphan-info | [arsenetar/send2trash](https://github.com/arsenetar/send2trash) | [0f82317d68](https://github.com/arsenetar/send2trash/commit/0f82317d685db5c2358246bb187e4723ffb045dc), 2026-12-26 | BSD-3-Clause | 1 | 5 of 24 | 24 |
| depbisect-unverified-removals | [DoneitP1/DepBisect](https://github.com/DoneitP1/DepBisect) | [547a4aa108](https://github.com/DoneitP1/DepBisect/commit/547a4aa1081e83761a76ec0bd6c70f38f4c02859), 2026-12-27 | MIT | 2 | 3 of 40 | 40 |
| semver-empty-parts | [python-semver/python-semver](https://github.com/python-semver/python-semver) | [dc6f76c200](https://github.com/python-semver/python-semver/commit/dc6f76c20018ba1232b793fe6598b8031f4ee82f), 2026-12-24 | BSD-3-Clause | 1 | 3 of 778 | 778 |
| ipaddr-subnet-match-method | [whitequark/ipaddr.js](https://github.com/whitequark/ipaddr.js) | [3125c33c45](https://github.com/whitequark/ipaddr.js/commit/3125c33c456446f0602a6d74e6cf7af3d24a283e), 2026-12-25 | MIT | 1 | 2 of 78 | 78 |
| url-template-unusual-values | [bramstein/url-template](https://github.com/bramstein/url-template) | [a942bec20f](https://github.com/bramstein/url-template/commit/a942bec20feec25c0b9bcf2c5c09118e2bfe8470), 2026-12-17 | BSD-3-Clause | 1 | 3 of 52 | 52 |
| obsohtml-integration-points | [j9t/obsohtml](https://github.com/j9t/obsohtml) | [c43733c2a4](https://github.com/j9t/obsohtml/commit/c43733c2a4370f39a7ee561c7385194150ba6480), 2026-12-13 | MIT | 1 | 1 of 76 | 76 |
| node-build-skip-prereleases | [nodenv/node-build-update-defs](https://github.com/nodenv/node-build-update-defs) | [e1651241ec](https://github.com/nodenv/node-build-update-defs/commit/e1651241ec2aa098baa22853967bb5f79c27020a), 2026-12-15 | MIT | 3 | 2 of 29 | 29 |
| agent-comms-stale-time | [omaribrahim6/agent-comms](https://github.com/omaribrahim6/agent-comms) | [722968d7f4](https://github.com/omaribrahim6/agent-comms/commit/722968d7f4869fd39e51aea5bad8fb2c7f5f6296), 2026-12-31 | MIT | 1 | 1 of 25 | 25 |
| cheapgen-rejected-price-batch | [jzr-supove/cheapgen](https://github.com/jzr-supove/cheapgen) | [4ceaf5e950](https://github.com/jzr-supove/cheapgen/commit/4ceaf5e9504beba5f5a77941763ef91d875421c9), 2026-12-07 | MIT | 2 | 1 of 44 | 44 |

- [tasks.json](tasks.json) has the base commit, reference commit, license notice, goal, visible files and test command of each task. The sources are not copied into this repository. `prepare` downloads them from GitHub.
- [proof.json](proof.json) names the tests that must fail before the reference change and pass after it. Each state was run twice in the sandbox with the same result.

## What is measured

Patchling's public `generateDiff` asks the model once per task. Each mode then applies the same diff:

| Mode | How it applies the diff |
| --- | --- |
| `anchored` | `applyAnchored`. Never calls a model. |
| `smartapply-offline` | `smartapply`, which refuses when it needs a model. |
| `smartapply-repair` | `smartapply` with repair requests to the same model. |

| Outcome | Meaning |
| --- | --- |
| `pass` | The chosen tests pass, no other test fails and none is missing. |
| `fail` | The diff was applied and the tests do not all pass. |
| `refused` | Patchling refused the diff. |
| `wrong_edit` | Patchling reported success, but the edit check below failed. This counts even if the tests pass. |
| `no_diff` | The model declined, sent no diff or reached the output limit. |
| `error` | The provider failed or a replay had no recorded reply. |

To find wrong edits, the runner compares the result with `git apply` if every hunk fits at the lines it names. Otherwise it compares the changed lines with the diff, which cannot prove that an edit is in the right place. Each applied row says in `edit` what was checked:

| `edit` | Meaning |
| --- | --- |
| `git` | The files equal Git's result. |
| `lines` | Exactly the lines in the diff changed. Their place is not proven. |
| `adapted` | As many lines changed as the diff asks for, but some differ. `smartapply` does this on purpose, for example after a rename. Or the diff deletes a line that no file has, and the files equal Git's result without that line. It can also be a wrong edit, so the report lists these rows to check by hand. `applyAnchored` never adapts a diff, so there it counts as `wrong`. |
| `unchecked` | The reply has no hunks to compare with, only edit blocks. |
| `wrong` | The files differ from Git's result, or lines are missing or made up. The outcome is `wrong_edit`. |

Rows have `disagrees: true` if two modes made different files from one diff.

## Run it

You need Node, Git and Docker or Podman. Podman has not been tried yet. The sources take 7 MB and the images 240 MB.

```sh
node benchmark/repos/run.js prepare
node benchmark/repos/run.js validate
node benchmark/repos/run.js check
node benchmark/repos/run.js run --model tencent/hy4-flash
```

`prepare` downloads the sources and builds the images. `validate` repeats the before and after proof. `check` runs the whole benchmark with scripted replies: the reference diff, a wrong diff, a stale diff, a refusal and a reply that was cut off. It also replays each run and compares the rows. The last command prints a cost estimate. All four are free.

A paid run needs all of these options and a key in `NANOGPT_API_KEY`:

```sh
node benchmark/repos/run.js run --model tencent/hy4-flash --max-tokens 65536 --live --max-usd 1 --out runs/hy4-flash
```

The run writes `trials.jsonl` with one row per task and mode (outcome, tokens, list price and time), and `replies.jsonl` with every raw reply. Use them to test a new version of Patchling at no cost:

```sh
node benchmark/repos/run.js replay runs/hy4-flash --out runs/hy4-flash-again
node benchmark/repos/run.js report runs/hy4-flash-again
```

A changed prompt or repair request has no recorded reply. Those rows are errors, never failures of the model.

## Cost of one run

These are estimates for all 12 tasks in all three modes, with list prices from the [NanoGPT catalog](https://nano-gpt.com/api/v1/models?detailed=true) on 2027-01-01. The publisher pages show the same prices for [Claude Opus 5.6](https://platform.claude.com/docs/en/about-claude/pricing) and [GPT-6.3 Astra](https://developers.openai.com/api/docs/pricing).

| Model | Input / output per million tokens | Likely cost | Every hunk repaired at the limit |
| --- | ---: | ---: | ---: |
| tencent/hy4-flash (default) | $0.07 / $0.281 | $0.02 | $0.41 |
| xiaomi/mimo-v2.6-flash (previous default) | $0.14 / $0.28 | $0.03 | $0.53 |
| anthropic/claude-opus-5.6 | $4 / $20 | $1.70 | $29.30 |
| openai/gpt-6.3-astra | $8 / $40 | $3.39 | $58.59 |

The likely cost is a guess and was too low for Hy4 Flash. Its two runs cost $0.053 and $0.062, because it used up to 29,490 output tokens for one reply. The guess assumes 81,000 input and 69,000 output tokens: 3 bytes per token, 3,000 reasoning tokens per request and one repair in a quarter of the tasks. The last column assumes a repair request for every hunk of the real change, one token per byte, 16,384 output tokens per request, cache-write rates and a 20% margin. A model that writes more hunks could cost more.

`--max-usd` is the real limit. Before each request the runner reserves the most it can cost and stops if that would pass the cap. It never retries. At the start it reads the current catalog and uses the higher of the two prices.

After a reply it counts the charge that NanoGPT returns in `usage.cost`, or the list price or NanoGPT's own estimate if one of them is higher. The charge [can be missing](https://docs.nano-gpt.com/migrate-from-openrouter). Then the list price counts with the 20% margin. Without token counts the whole reservation stays. `replies.jsonl` has the amount as `countedUsd`.

The cap relies on the provider respecting `max_tokens` and on surcharges of at most 20%. If a request costs more than its limit, the run stops there.

## Sandbox

Project tests and model-written code are untrusted. They run only in a container without network, host folders, environment variables from the host, root user or Linux capabilities. Memory, processes, disk and time are limited. Files go in through standard input and are gone when the container ends. Before any project code runs, a probe checks the isolation from the inside. Without Docker or Podman the benchmark refuses to run.

## Limits

- **12 tasks are a small sample.** If a model passes all 12, its 95% interval is still 76% to 100%. At 6 of 12 it is 25% to 75%. The benchmark can show large differences between models. It cannot rank similar ones. Differences between modes are more reliable, because all modes apply the same diff.
- **The tasks are easier than daily work.** They were picked by hand for small changes, fast tests and few dependencies. The model is shown the right files, which hides the problem of finding them.
- **One attempt per task.** `generateDiff` uses temperature 1 by default, so a second run can give other results.
- **The goals were written by Claude Opus 5.6** after reading the real change and its tests. This could favor Claude models. At least three reference changes were also written with help from a Claude model.
- **At least two goals ask for more than their tests check.** A solution of `babelfish-script-before-region` also passes if it never raises the requested error for a second region or script. One of `pychord-omitted-notes` also passes if it tries a missing third before a missing fifth.
- **Newer models may know the changes.** All commits are public. A model trained after December 2026 may have seen them.
- **Some suites are partial.** Tests that need Git, type checkers or other extra tools are left out. The command in `tasks.json` is exact.
- **Cheating is not detected.** Model-written code runs in the same process as the tests. The runner catches code that ends early, not code that fakes results.

`applyAnchored` refuses the correct reference diff of `obsohtml-integration-points` as ambiguous. Offline `smartapply` applies it exactly. The task stays in, because removing tasks that Patchling handles badly would make the result look better.
