# What does it cost to apply a patch?

The tables below describe the [saved comparison](../benchmark/compare/g04-results.jsonl). The [offline command](#reproduce) scores the current checkout, which now recovers two missing header markers and preserves two explicit identifier replacements. On the same 200 patches it returns 163 exact results, refuses one and defers 36 for model review. The four additional matches concern file contents only. A matching patch can still leave code that fails its tests.

On 200 verified G04 patches, smartapply returned **159 byte-exact projects** and the GLM-5.3 whole-file rewrite returned **103**. Both processed the same original files and incoming edits. Smartapply tried local application before invoking DeepSeek V4.1 Flash. One apply is one corpus case. [Corpus and grading](../benchmark/rescued/README.md)

| Method | Byte-exact | Wrong | Refused or truncated | p50 ms | p95 ms | Billed USD | USD / 1k applies |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| smartapply + DeepSeek V4.1 Flash | 159/200 (79.5%) | 12 | 29 | 3.147 | 2,718.628 | 0.003555460 | 0.0178 |
| GLM-5.3 whole-file rewrite | 103/200 (51.5%) | 96 | 1 | 6,117.656 | 18,303.064 | 0.176919400 | 0.8846 |
| Morph V3 Fast | Unmeasured | — | — | — | — | — | — |

**Verdict.** On the 157 controlled historical edits, smartapply reproduced 144 exactly and GLM-5.3 reproduced 76. All 159 exact smartapply results came from local application. Of the 36 cases sent to DeepSeek, eight returned incorrect files and 28 were refused. GLM was more effective on the 43 archived attempts, where it recovered 27 exact files to smartapply’s 15. For edits like these, deterministic application earns its place as the first step. The measured fallback added cost without increasing byte-exact accuracy. Comparing either approach with Morph still requires a credential for its specialized API. [Morph API](https://openrouter.ai/morph/morph-v3-fast)

The workflows differed in how they resolved filenames. In 25 archived unified diffs, the destination header named a different file or included a timestamp. The whole-file adapter used the existing source path or the sole supplied file. GLM returned 18 exact rewrites on those 25 cases. Production smartapply processed the raw patches and refused all 25. This difference accounts for much of the split between the archived and controlled results. [Per-case results](../benchmark/compare/g04-results.jsonl)

## Paired six-case sample

GPT-6.2 Astra was measured on six cases selected before scoring, using the same original files and edits. Three were archived compiler repairs and three were controlled edits. The selection rule below admitted 177 of the 200 cases. The Aider transcript and 22 archived compiler repairs exceeded the 4,096-byte limit.

| Method | Byte-exact | Wrong | Refused or truncated | p50 ms | p95 ms | Billed USD | USD / 1k applies |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| smartapply + DeepSeek V4.1 Flash | 4/6 (66.7%) | 0 | 2 | 1.526 | 5,170.976 | 0.000363119 | 0.0605 |
| GLM-5.3 whole-file rewrite | 6/6 (100.0%) | 0 | 0 | 6,116.817 | 14,734.687 | 0.005557600 | 0.9263 |
| GPT-6.2 Astra whole-file rewrite | 3/6 (50.0%) | 3 | 0 | 4,535.878 | 7,584.890 | 0.137465000 | 22.9108 |

GLM-5.3 is Z.ai's August 2026 flagship coding model. It made a whole-file rewrite on every case. Its more affordable token rates let the run cover all 200 cases. GPT-6.2 Astra used the same rewrite prompt on the smaller sample. Both used low reasoning effort and a 2,048-token cap. [Z.ai model release](https://z.ai/blog/glm-5.3) · [GPT-6.2 Astra](https://openrouter.ai/openai/gpt-6.2-astra)

The corpus contains 42 archived compiler-repair attempts, one failed Aider edit and 157 controlled model-generated edits. Every project was scored byte-for-byte, including line endings and paths. Counts describe these deliberately difficult cases. Timing includes API round trips in batches of up to four cases per broad run. Parts of the broad runs overlapped. The additional Astra calls were submitted serially. Measurements used Linux x64, an AMD Ryzen 9 5900X and Node v24.22.1. The record includes the corpus hash, code revisions, model routes, charges and timings. [Case results](../benchmark/compare/g04-results.jsonl)

## Pilot on verified rescued patches

These are the first two hand-checked G04 cases, both C expression-evaluator files with a failed Qwen2.5-Coder-7B patch. One file needed a pointer declaration repaired. The other patch also contained a corrupt hunk. Both failed Git's apply check. [Upstream corpus source](https://github.com/trickl/llm-patch/tree/8099f70cf5e5c6bd7e552431022915ecdbe8100b/benchmarks/generated/20251213T225259Z/c)

| Method | Exact / applies | p50 ms | p95 ms | Billed USD | API USD / 1k applies |
| --- | ---: | ---: | ---: | ---: | ---: |
| smartapply + DeepSeek (DeepInfra) | 1 / 2 | 12.187 | 5,827.079 | 0.000539931 | 0.2700 |
| Morph V3 Fast | Unmeasured | — | — | — | — |
| GPT-6.2 Astra whole-file rewrite | 1 / 2 | 6,661.240 | 8,091.263 | 0.089526100 | 44.7631 |

**Earlier pilot.** Both methods returned the wrong bytes on the first file and exactly matched the second. This version of smartapply called the fallback on the second file. The integrated version in the 200-case comparison handled both files locally at zero API cost, with the same two outcomes. [Per-case pilot results](../benchmark/compare/pilot.json)

The smartapply row covers one complete run with a pinned DeepInfra backend. Two earlier fallback requests on automatic routing returned HTTP 500. At publication, both charges were unresolved, each reserved at up to $0.002187. Including the route investigation, all pilot requests cost $0.090066031 to $0.094440031. GPT-6.2 Astra used low reasoning effort. Both models had a 2,048-token output cap. Measurements ran on Linux x64, AMD Ryzen 9 5900X, Node v24.22.1.

## Measurement audit

The final tables use $0.317939860 in billed inference. The whole experiment also includes the two-case pilot, a superseded smartapply version and earlier rewrite requests that lacked the correct original file. I compared request bodies across all 200 cases, corrected and remeasured all 25 affected GLM cases, and completed the Astra sample with the corrected adapter. All published whole-file requests contain their original file. The integrated smartapply run used the production entry point after G24 and G25 merged. The tables count each selected case once per method.

Total confirmed charges were $0.466303357. Three earlier HTTP errors still had no provider billing record. Reserving their full request bounds adds up to $0.136564, putting total exposure at $0.602867357. The case-level figures use settled charges from the measured runs. [NanoGPT billing lookup semantics](https://docs.nano-gpt.com/api-reference/endpoint/request-billing)

## Reproduce

The saved tables retain the models and list prices from the original run. New live comparisons use Hy4 Flash on Tencent for `smartapply`, GLM 5.4 on Z.ai for `glm`, GPT-6.3 Astra for `frontier` and Morph V3 Fast for `morph`. The runner checks availability and rates before requesting an edit. The old tables do not measure this combination.

Use the Node version in `.nvmrc` to run the local path, regenerate the tables from saved measurements, or exercise the mocked providers.

```sh
node benchmark/compare/run.js benchmark/rescued/corpus.json
node benchmark/compare/report.js benchmark/compare/g04-results.jsonl
node benchmark/compare/report.js --paired benchmark/compare/g04-results.jsonl
node --test test/compare-benchmark.test.js
```

For a live comparison, set `NANOGPT_API_KEY` for smartapply, GLM and Astra, and `OPENROUTER_API_KEY` for Morph. Use a public or authorized corpus. Set `BUDGET_USD` to the remaining approved spend, then supply the corpus path.

```sh
node benchmark/compare/run.js "$CORPUS" \
  --methods smartapply,morph,frontier --budget-usd "$BUDGET_USD" \
  --max-tokens 2048 --out run.jsonl
```

For the budget-bounded G04 cohort, run the following before grading. The selector takes up to six cases, cycling through sources in alphabetical order. It alternates between patches with at most 1,024 input bytes and those with 1,025 to 4,096. It draws from the other band if one is empty. Within each source and band, the smallest SHA-256 of the case ID wins. Input size sums original file contents and patch bytes. Larger edits are outside this cohort.

```sh
node benchmark/compare/sample.js benchmark/rescued/corpus.json > subset.json
```

Methods rotate their start order across cases. Use `--methods smartapply,glm --jobs 4` on the full corpus for the broad comparison, then `--methods frontier` on the six-case file for Astra. Each invocation has its own spend ceiling. When continuing after an interruption, deduct settled charges and outstanding reservations before setting the next ceiling.

- **Accuracy** counts cases where every filename and every character match, including the final newline. Any returned project that differs from the expected map is wrong, including a silent no-op. An explicit refusal or truncated completion also counts against accuracy. Ground truth is used only for grading. Each baseline handles explicit deletions locally. For multi-file rewrites, the runner splits parseable file patches and preserves other files. When splitting fails it offers the original edit to each existing file. Source, edit and response stay in memory.
- **Latency** measures elapsed time from the apply call through completion of its last file request. Percentiles use nearest rank across all attempts. Model discovery, corpus I/O and grading are outside the timer. Times include the chosen gateway and provider. A single run per case gives a workload distribution.
- **Cost** sums provider-reported USD charges, including billable incomplete outputs, and divides by the number of attempted cases, scaled to 1,000. Local compute is excluded. The runner checks model availability and token rates, reserves a conservative input and capped-output allowance before each call, and uses zero client retries. An intermittent provider error counts against accuracy. An unresolved charge leaves its reservation in place. Missing billing data, insufficient remaining budget or a whole batch of failed requests stops the run. The JSONL file records the corpus hash, revision, model rates, reservations, settlements and case-level measurements. A complete run ends with an explicit completion record.

## Models and list prices

These public list prices were checked on December 3, 2026. They are USD per million tokens at standard short-context rates. Actual charges, including provider selection and caching, come from each response.

| Method | Gateway and model | Input | Output | Source |
| --- | --- | ---: | ---: | --- |
| smartapply fallback | NanoGPT/DeepInfra · `deepseek/deepseek-v4.1-flash-1017` | $0.147 | $0.441 | [NanoGPT provider rates](https://api.nano-gpt.com/api/models/deepseek%2Fdeepseek-v4.1-flash-1017/providers) |
| Commercial fast apply | OpenRouter · `morph/morph-v3-fast` | $0.80 | $1.20 | [Morph model and required prompt](https://openrouter.ai/morph/morph-v3-fast) |
| Whole-file rewrite | NanoGPT/Reka · `z-ai/glm-5.3` | $0.60 | $1.10 | [NanoGPT provider rates](https://api.nano-gpt.com/api/models/z-ai%2Fglm-5.3/providers) |
| Frontier whole-file rewrite | NanoGPT · `openai/gpt-6.2-astra` | $8.00 | $40.00 | [NanoGPT priced model catalog](https://nano-gpt.com/api/v1/models?detailed=true) |

The Morph adapter sends the documented instruction, code and update tags. Its update contains the incoming patch verbatim. A future result would measure how Morph handles these patch formats. [Morph Fast Apply](https://www.morphllm.com/fast-apply-model)
