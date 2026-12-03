# What does it cost to apply a patch?

The comparison measures the same edit three ways. Patchling tries deterministic application before calling DeepSeek V4.1 Flash. Morph V3 Fast receives the original file and the proposed edit. GPT-6.2 Astra rewrites the entire target file from those same inputs. One apply means one corpus case, even when the patch touches several files.

## Generated-corpus baseline

| Method | Exact / applies | Wrong | Refused | Needs model | p50 ms | p95 ms | API USD / 1k applies |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| smartapply, stopping at the first model step | 98 / 128 (76.6%) | 7 | 0 | 23 | 0.056 | 1.388 | 0.0000 |

**Verdict.** On the 128 generated fixtures, smartapply produced the byte-exact expected project on 98 cases without a model call. Twenty-three cases reached the fallback, and seven returned a different project or left the input unchanged. The generated labels have known limitations. Choosing between the three methods requires live measurements on the independently verified G04 rescued patches. [Generated corpus and label caveats](../benchmark/README.md)

The baseline used Node v24.22.1 on Linux and Patchling source revision `8299976c05c4ebaac0a9c9e02f494532d0847386`. The SHA-256 of `benchmark/diff-corpus.json` was `e07896b9fa13b302530a07b82967c3ac2dd600254f7e70626e9974f131eb593d`. Times include detecting that a model is needed on those 23 cases. Fallback latency and cost are unmeasured here.

## Reproduce

Run the deterministic path or the mocked provider tests from a checkout using the Node version in `.nvmrc`.

```sh
node benchmark/compare/run.js benchmark/diff-corpus.json
node --test test/compare-benchmark.test.js
```

For a live comparison, set `NANOGPT_API_KEY` for smartapply and the frontier model, and `OPENROUTER_API_KEY` for Morph. Use a public or authorized corpus. Set `BUDGET_USD` to the remaining approved spend, then supply the corpus path.

```sh
node benchmark/compare/run.js "$CORPUS" \
  --methods smartapply,morph,frontier --budget-usd "$BUDGET_USD" \
  --max-tokens 2048 --out run.jsonl
```

Use `--limit N` for a paired sample selected by sorting SHA-256 hashes of case IDs. Omit it for the complete corpus. Methods rotate their start order across cases. Use `--methods smartapply,frontier` to measure the NanoGPT arms on their own. Each invocation has its own spend ceiling. When continuing after an interruption, deduct settled charges and outstanding reservations before setting the next ceiling.

- **Accuracy** counts cases where every filename and every character match, including the final newline. Any returned project that differs from the expected map is wrong, including a silent no-op. An explicit refusal or truncated completion also counts against accuracy. Ground truth is used only for grading. Each baseline handles explicit deletions locally. For multi-file rewrites, the runner splits parseable file patches and preserves other files. When splitting fails it offers the original edit to each existing file. Source, edit and response stay in memory.
- **Latency** measures elapsed time from the apply call through completion of its last file request. Percentiles use nearest rank across all attempts. Model discovery, corpus I/O and grading are outside the timer. Times include the chosen gateway and provider. A single run per case gives a workload distribution.
- **Cost** sums provider-reported USD charges, including billable incomplete outputs, and divides by the number of attempted cases, scaled to 1,000. Local compute is excluded. The runner checks model availability and token rates, reserves a conservative input and capped-output allowance before each call, and uses zero client retries. A provider error or missing charge stops the run. The JSONL file records the corpus hash, revision, model rates, reservations, settlements and case-level measurements. A complete run ends with an explicit completion record.

## Models and list prices

These public list prices were checked on December 3, 2026. They are USD per million tokens at standard short-context rates. Actual charges, including provider selection and caching, come from each response.

| Method | Gateway and model | Input | Output | Source |
| --- | --- | ---: | ---: | --- |
| smartapply fallback | NanoGPT · `deepseek/deepseek-v4.1-flash-1017` | $0.10 | $0.60 | [NanoGPT priced model catalog](https://nano-gpt.com/api/v1/models?detailed=true) |
| Commercial fast apply | OpenRouter · `morph/morph-v3-fast` | $0.80 | $1.20 | [Morph model and required prompt](https://openrouter.ai/morph/morph-v3-fast) |
| Frontier whole-file rewrite | NanoGPT · `openai/gpt-6.2-astra` | $8.00 | $40.00 | [NanoGPT priced model catalog](https://nano-gpt.com/api/v1/models?detailed=true) |

Morph gets its documented instruction, code and update tags, with the edit in its original format. Its preferred edit-snippet format may differ from the corpus patches, so its score answers how it performs on these incoming edits. [Morph Fast Apply](https://www.morphllm.com/fast-apply-model)
