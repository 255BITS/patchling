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

Deterministic applies and failed requests are free. A request that returns an updated map after using a model consumes one billable apply across all its files. Bound request bytes, file count and provider input/output tokens. Reserve tenant quota before a model call.

Reserve each idempotency key per tenant and bind it to the request body. Concurrent retries share one result and charge. Reusing a key with a different body returns `409`. Keep the result encrypted for the disclosed retry window, then expire it. Omit files and diffs from logs.

## Cost per apply

G05 ran the integrated engine on 200 selected patches. It returned 159 byte-exact projects, 12 wrong results and 29 refusals. All 159 exact results came from local application. DeepSeek V4.1 Flash handled 36 fallbacks and returned eight wrong results and 28 refusals. Total provider spend was **$0.0035554596**, or **$0.000017777298 per incoming apply** ($0.017777298 per 1,000). [G05 report and case records](https://github.com/255BITS/patchling/blob/e5093ebe49be9867621ab87c7edf25702ec79a56/docs/fast-apply-comparison.md)

With **N** incoming requests, **S** total provider spend including failures and retries, and **B** returned maps that used a model, average provider cost is **S/N**. If B is positive, the direct-cost break-even price per billable apply is **(S + hosting cost for all N requests) / B**. Here B was eight under the proposed billing rule. Each billable return would have to cover $0.00044443245 before hosting, and every one was incorrect. This workload provides no demonstrated accuracy benefit to justify charging for fallback.

The earlier two-edit pilot paid $0.000539931 for one model repair. The integrated engine applied both edits locally for $0 in provider fees, with one exact result and one wrong result. Production traffic mix, accuracy and hosting cost remain unknown. [Historical pilot and integrated replay](https://github.com/255BITS/patchling/blob/e5093ebe49be9867621ab87c7edf25702ec79a56/docs/fast-apply-comparison.md#pilot-on-verified-rescued-patches)
