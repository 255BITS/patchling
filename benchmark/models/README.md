# NanoGPT transformation benchmark

Each model gets one attempt on each of [30 fixed public tasks](tasks.json). There are eight code edits, eight JSON edits, seven SVG edits and seven Markdown edits. Tasks cover insertion, deletion, duplicate text, edits to multiple files and preserving adjacent content. The prompts and small synthetic files are part of this repository.

## Recorded run

On 2026-12-03 UTC, eight models completed 240 trials. Four models passed all 30 tasks. The provider reported $0.010703365 for 250 generation and repair calls. Account coverage applied to six models. The journal records the exact Patchling source revision and the 30-task fixture hash. [Per-task measurements](results/2026-12-03.jsonl) · [Published table](../../README.md#model-benchmark) · [Source used for the run](https://github.com/255BITS/patchling/tree/8d0ad7a964ebe7033d19e33f728a07df34ad9e84)

## What the score measures

The JS library builds the environment from the initial files, calls `generateDiff`, then passes the generated patch to `smartapply`. Repairs use the same model as generation. Patches targeting a path outside the task's before/after file names fail the trial. All edits stay in memory.

A trial passes when the resulting file names and contents match the answer. Code, Markdown, SVG and untouched files must match byte for byte, including final newlines. Edited JSON files must parse and match by value, including array order. The model sees the goal, original files and an instruction to preserve other content and formatting. It never receives the answer. A missing patch, error, truncation or wrong result gets zero. The denominator is always 30.

Latency runs from generation through the last repair, including failures. The table reports the median of the 30 elapsed times per model. Costs include generation and repair calls. Billed USD comes from NanoGPT's currency-tagged pricing metadata and can be zero for covered requests. The list-price comparison multiplies reported prompt and completion tokens by the public input and output rates captured at the start, before discounts. Missing data makes that model's corresponding cost total unknown.

## Check the December 3 results

The [recorded journal](results/2026-12-03.jsonl) predates the Hy4 Flash default. Render it offline with `node benchmark/models/run.js report benchmark/models/results/2026-12-03.jsonl`. The renderer validates both the current roster and the original December 3 roster.

## Plan a new run

Use the repository's Node version (`.nvmrc`). From its root, check the current eight model IDs and cost projection with an unauthenticated catalog request.

```sh
node benchmark/models/run.js plan
```

The plan rejects missing or paused IDs, non-text models and unavailable pricing. The roster is pinned in [suite.js](suite.js). If a model retires, update the roster in a new revision and keep earlier dated journals with their original revisions.

For a live run, provide an authorized NanoGPT key in `NANOGPT_API_KEY` and set `APPROVED_USD` to the amount approved for this run. Choose a fresh output file. The runner checks the whole plan against that amount, then reserves a full call allowance before each request. A lost response retains its reservation. It runs four trials at a time, rotating the model order after each task. Each call uses temperature zero, a 1,024-token output cap, standard NanoGPT routing and no client retries. The request-size limit is 6,144 UTF-8 bytes including a 512-byte allowance for chat framing. The projection allows one generation call plus at most one repair per allowed path, public input/output rates with a 20% margin, and advertised cache charges.

```sh
node benchmark/models/run.js run results.jsonl "$APPROVED_USD"
node benchmark/models/run.js report results.jsonl
node benchmark/models/run.js report results.jsonl html
```

A journal begins with the timestamp, source revision, fixture hash, roster, rates and limits. The remaining lines contain per-trial outcomes, elapsed milliseconds, HTTP statuses, token counts and reported USD charges. No generated content is stored. The runner refuses to overwrite an existing journal. The renderer requires a complete set of unique model/task pairs and the matching suite and roster. Keep an interrupted journal when budgeting another run.

```sh
node --test test/model-benchmark.test.js
```

The offline controls replay a reference patch for every task through the same public library entry points. They also exercise wrong edits, unexpected paths, missing patches, paid-but-truncated responses, concurrent reservations and incomplete reports.
