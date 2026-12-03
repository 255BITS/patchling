# Proposed hosted smartapply API

A team that already generates diffs could call `POST https://api.patchling.app/v1/apply` from its backend. Patchling would manage the model provider and return edited files for the caller to review. One apply takes one diff across one or more UTF-8 text files.

## Request and result

Authenticate with a tenant-scoped bearer token and supply an `Idempotency-Key`. This request changes a title from “Draft” to “Ready”.

```json
{
  "files": { "title.txt": "Draft\n" },
  "diff": "--- a/title.txt\n+++ b/title.txt\n@@ -1 +1 @@\n-Draft\n+Ready\n",
  "allow_llm": false
}
```

This diff applies deterministically. The service would return HTTP 200 with the complete updated file map and the chargeable unit count.

```json
{
  "files": { "title.txt": "Ready\n" },
  "usage": { "llm_files": 0, "billable_applies": 0 }
}
```

Try smartapply’s deterministic path per file. If any file needs a model, the default `allow_llm: false` returns `422 fallback_required` with the unresolved paths. With explicit opt-in, send only those files and their patches to the configured provider. Use `smartapplyDetailed` to distinguish clean, adapted, deleted, model-repaired and failed files. Return the updated map, omitting deleted files, only if all files succeeded. The caller decides whether to persist the edits.

## Billing and retries

A deterministic apply is free. Charge one unit for a successful request that used a model, even if several files needed repair. Failed requests cost the caller zero. Bound request bytes, file count and provider input/output tokens per request. Reserve tenant quota before making a provider call.

Reserve each idempotency key per tenant and bind it to the request body. Concurrent or repeated submissions share one result and charge. Reusing a key with a different body returns `409`. Store the result encrypted for a disclosed retry window, expire it afterwards, and keep file contents and diffs out of logs.

## Cost per apply

For a G05 smartapply run, let **N** be distinct attempted requests, **B** successful requests that used a model and **S** total provider spend in USD, including failed attempts and internal retries. Average provider cost per incoming apply is **S/N**. Divide G05’s USD per 1,000 attempted applies by 1,000 to get this figure. To cover both free and metered traffic, the break-even price per billable apply is **(S + hosting cost for all N requests) / B**, provided B is positive.

G05’s offline comparison on 128 generated diffs returned 98 exact file maps, deferred 23 requests to fallback and graded 7 other outcomes as refused or wrong. With model calls disabled, S and B were both zero. Paid fallback cost, success rate and hosting cost remain unknown. A live G05 result should identify the corpus revision, model, N, B and S before it informs pricing. [Corpus used on 2026-12-03](https://github.com/255BITS/patchling/blob/8299976c05c4ebaac0a9c9e02f494532d0847386/benchmark/diff-corpus.json)
