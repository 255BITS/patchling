# Proposed hosted smartapply API

A team that already generates diffs could call `POST https://api.patchling.app/v1/apply` from its backend. Patchling would manage the model provider and return edited files for review. One apply takes one diff across one or more UTF-8 text files.

## Request and result

The caller supplies a tenant-scoped bearer token and an `Idempotency-Key`. This request changes a title from “Draft” to “Ready”.

```json
{
  "files": { "title.txt": "Draft\n" },
  "diff": "--- a/title.txt\n+++ b/title.txt\n@@ -1 +1 @@\n-Draft\n+Ready\n",
  "allow_llm": false
}
```

The diff applies deterministically. HTTP 200 would return the complete updated map and usage.

```json
{"files": {"title.txt": "Ready\n"}, "usage": {"llm_files": 0, "billable_applies": 0}}
```

Try deterministic apply per file. With the default `allow_llm: false`, return `422 fallback_required` and the unresolved paths if any file needs a model. With opt-in, send only each unresolved file and its patch to the configured provider. Use `smartapplyDetailed` to check every result. Return the updated map, omitting deleted files, only when every file succeeds. The caller decides whether to persist the edits.

## Billing and retries

Deterministic applies and failed requests are free. A successful request that used a model consumes one billable apply across all its files. Bound request bytes, file count and provider input/output tokens. Reserve tenant quota before a model call.

Reserve each idempotency key per tenant and bind it to the request body. Concurrent retries share one result and charge. Reusing a key with a different body returns `409`. Keep the result encrypted for the disclosed retry window, then expire it. Omit files and diffs from logs.

## Cost per apply

For **N** distinct requests, **B** successful requests that used a model and **S** total provider spend in USD (including failures and retries), provider cost per incoming apply is **S/N**. Break-even price per billable apply is **(S + hosting cost for all N requests) / B**, when B is positive.

G05’s generated corpus deferred 23 of 128 diffs with fallback disabled (98 exact file maps). On two hand-checked C edits, smartapply returned one incorrect deterministic edit at zero provider cost and one exact model repair. With DeepSeek V4.1 Flash pinned to DeepInfra, **N = 2, B = 1 and S = $0.000539931**. That is **$0.0002699655 per incoming apply** and **$0.000539931 per billable apply** before hosting. GPT-6.2 Astra’s whole-file rewrite also matched one of two and averaged $0.04476305 per apply.

Two earlier auto-routed fallback attempts returned HTTP 500 with unknown charges. The pinned-route result excludes those attempts. Production fallback frequency, failure costs and hosting cost remain open. [G05 measurements and per-case results](https://github.com/255BITS/patchling/blob/f17b8fceb23902562df35f7fd7a3423a861c3507/docs/fast-apply-comparison.md#pilot-on-verified-rescued-patches)
