# Rescued patches

These tables describe the historical engine with recorded model responses. [Replay the measurement](#replay-the-measurement) or [run the current engine locally](../../docs/fast-apply-comparison.md#reproduce) for a separate comparison.

**On these 200 deliberately difficult model-emitted patches, smartapply produced the exact expected files in 160 cases, returned wrong files in 5 and refused 35.** Of the 162 cases Git refused, smartapply recovered 123 exactly. Its fallback used a local Qwen2.5-Coder-1.5B-Instruct model and was invoked on 36 cases.

The sample contains 42 archived compiler-repair benchmark attempts, one failed Aider edit from SWE-bench Lite, and 157 controlled `generateDiff` trials on historical edits. The counts measure file application on this selection. A typical project's success rate, whether the submitted code compiles, and the behavior of other fallback models require separate measurements.

| Tool | Correct | Wrong | Refused |
| --- | ---: | ---: | ---: |
| git apply | 31 | 7 | 162 |
| GNU patch --fuzz=2 | 84 | 21 | 95 |
| applyDiff | 82 | 0 | 118 |
| smartapply | 160 | 5 | 35 |

### Archived attempts · 43 cases

| Tool | Correct | Wrong | Refused |
| --- | ---: | ---: | ---: |
| git apply | 0 | 0 | 43 |
| GNU patch --fuzz=2 | 10 | 11 | 22 |
| applyDiff | 7 | 0 | 36 |
| smartapply | 15 | 2 | 26 |

### Controlled historical edits · 157 cases

| Tool | Correct | Wrong | Refused |
| --- | ---: | ---: | ---: |
| git apply | 31 | 7 | 119 |
| GNU patch --fuzz=2 | 74 | 10 | 73 |
| applyDiff | 75 | 0 | 82 |
| smartapply | 145 | 3 | 9 |

## Replay the measurement

Use a supported Node runtime, Git, tar and GNU patch. From the repository root, use `--reference` to replay the published table offline. It unpacks the [recorded benchmark revision](https://github.com/255BITS/patchling/commit/f2585f3431380fcb585fe2857afbc4ea91521fda) from local Git history in a temporary directory. This requires a checkout containing that commit. Your branch and working files stay in place.

```sh
node benchmark/rescued/run.js --reference
results=$(mktemp)
node benchmark/rescued/run.js --reference --json > "$results"
diff -u benchmark/rescued/results.json "$results"
node --test benchmark/rescued/*.test.js
```

For the **current checkout**, run `node benchmark/compare/run.js benchmark/rescued/corpus.json`. It scores local edits and counts cases that need a model as deferred. To test the current engine with recorded replies, use `node benchmark/rescued/run.js` without `--reference`. If a repair request has changed, replay stops at the first missing recording. That prevents a reply from being credited to a different prompt.

- [corpus.json](corpus.json) is an array of single-file cases. Each has a stable `id`, an `original` file map, the emitted `patch`, an `expected` file map and `provenance`. Source links, original paths, revisions and applicable license notices are in each record.
- [results.json](results.json) records each tool's outcome, the cohort and whether smartapply called its model. Join to the corpus by `id`.
- [replies.json](replies.json) contains actual local model responses keyed by a SHA-256 digest of the model, messages, temperature and output limit. The runner calls the public `smartapply` and `callLlmForApply` APIs and injects playback only at the completion transport. It recomputes parsing, deterministic application, intent checks, refusals and file comparisons. A changed prompt with no recording stops replay.
- The reference run used Node 24.22.1, Git 2.53.0 and GNU patch 2.7.6 on Linux. The engine source is pinned at [Patchling 1c6fe10927](https://github.com/255BITS/patchling/tree/1c6fe109270e2bc9ce65cdbc1eb8837f3ae71b23/src). The scorer in this directory is [run.js](run.js).

## Scoring

**Correct** requires a successful return and an exact match of the entire resulting file map, including whitespace, EOF newlines and any extra files. **Refused** means the tool signaled failure and left every file unchanged. **Wrong** includes a successful no-op, any differing file map and partial writes followed by rejection. Infrastructure errors stop the run. Every expected result changes the input.

Git runs `git apply --whitespace=nowarn`. GNU patch runs forward-only with `--unified --batch --fuzz=2`, suppresses backups and sends rejects to stdout. Both use `-p1` for Git-prefixed paths and `-p0` for plain paths. The runner supplies the original patch body verbatim. Patchling receives the same file map and patch string in memory. `applyDiff` signals refusal via `changed: false` and smartapply via `SmartApplyError`.

## Where the edits and labels came from

1. **Archived compiler repairs (42).** Qwen2.5-Coder 7B emitted 27 patches and Llama 3.2 3B emitted 15 in Tim Gee's llm-patch benchmark. The models received compiler diagnostics for generated arithmetic evaluators in C, Java, Python and TypeScript. Every selected attempt has an archived Git refusal. Upstream rewrote filenames for its Git baseline. Here each original `before.*` file and archived diff are preserved byte-for-byte. The task requested an in-place edit to that file, including when the model used a different output label. For admission, each effective replacement had to match the original text at a reviewed location. The label applies only those explicit replacements, preserving the remaining bytes and EOF. The independent corpus test rebuilds each label from those locations and checks the source Git blob IDs. [Upstream archive](https://github.com/trickl/llm-patch/tree/8099f70cf5e5c6bd7e552431022915ecdbe8100b/benchmarks/generated)
2. **Aider transcript (1).** GPT-4o sent a SEARCH/REPLACE block using the wrong Django test superclass. The transcript shows Aider rejecting it, a corrected block, and Aider accepting the retry. The benchmark input is the original rejected block including its path and fence. The expected bytes use the retry at its unique position in the full file from the SWE-bench base revision. The two edits have the same added lines. [Failure and retry](https://github.com/Aider-AI/aider-swe-bench/blob/6e98cd6c3b2cbcba12976d6ae1b07f847480cb74/predictions/multi-models--gpt-4o--openrouter-anthropic-claude-3-opus/django__django-15400.md#L1254)
3. **Controlled trials (157).** We selected small, single-block replacements from the histories of Exercism's Python track (76), Ramda (45) and Rustlings (36). Each model received a complete historical file under its basename and a request to make the real source edit. The historical child commit supplies the expected bytes independently of the four tools. We kept one submission per commit whose ordered net `-`/`+` changes reproduced the requested edit after removing identical restatements. Git had to refuse the emitted patch (119) or report a nonzero hunk offset (38). Empty, unrelated, truncated, ambiguously targeted and unlicensed candidates were excluded. Codex reviewed the admitted changes against their source records. These trials measure rescues of actual model output on prompted edits. [Exercism](https://github.com/exercism/python) · [Ramda](https://github.com/ramda/ramda) · [Rustlings](https://github.com/rust-lang/rustlings)

The controlled selection used a shuffle with seed 42 of modified files from each repository's first-parent history, then interleaved repositories. The candidate pool held 681 historical changes. We made 1,251 local generation calls, and 1,246 returned a complete response. Each original and target was at most 2,300 bytes, with a unique old block and a replacement of at most three lines on each side. We used both the parent and child license notices. We took eligible cases in trial order until the corpus reached 200, checking the historical target Git blobs and deduplicating emitted patches. Tool results from GNU patch and Patchling played no part in admission. Selecting cases by Git failure or offset makes this a conditional benchmark.

## Local model settings

Generation used llama.cpp build 9616 (`f58bad413`), Q4_K_M quantization, temperature 0 and a 768-token output limit. Each patch is the exact fenced diff extracted by the public `generateDiff` API. [Patchling generation revision](https://github.com/255BITS/patchling/tree/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/src)

| Model used locally | Included generations | Weights |
| --- | ---: | --- |
| Qwen2.5-Coder-0.5B-Instruct | 6 | [Pinned GGUF](https://huggingface.co/Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF/tree/ebb2015119c907b064c512bf053e945850b5875f) |
| Qwen2.5-Coder-1.5B-Instruct | 13 | [Pinned GGUF](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/tree/f86cb2c1fa58255f8052cc32aeede1b7482d4361) |
| Qwen2.5-Coder-7B-Instruct | 138 | [Pinned GGUF](https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/tree/13fb94bfda8c8cf22497dc57b78f391a9acb426a) |

For the 0.5B and 1.5B runs, the environment was `buildEnvironment(original)` and the goal was `provenance.goal`. The 7B run appended `"\nRequested change:\n" + provenance.goal` to that environment and used `"Edit " + filename + " as requested below."` as the goal. Each controlled case includes the source project path and both commits.

Smartapply used the 1.5B weights above as its fallback, temperature 0 and a 4,096-token output limit. **Use a scratch checkout for recording.** The command rewrites `benchmark/rescued/replies.json` after each batch and removes unused recordings at completion. To capture missing responses, serve those weights with llama.cpp under the alias `qwen-coder-1.5b` and run `node benchmark/rescued/run.js --record-local http://127.0.0.1:39185/v1`. This opt-in mode contacts loopback only and reuses matching captures. To capture the entire fallback set afresh, start with an empty JSON object in `replies.json`. Rerunning model inference can change individual completions.

Redistribution notices are retained in [licenses/](licenses/). Each case lists the grants covering its source material.
