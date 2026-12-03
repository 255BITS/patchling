---
title: What happens when a model gets the line number wrong in a diff?
published: false
tags: javascript, tutorial, opensource, ai
---

Open the stream overlay, select `config.json`, replace the title `MIKKEL GARCIA` with `NIGHT SHIFT`, and press **↻ replay**. The lower third picks up the new name while the subtitle stays `TECH CONFLUENCE`. That gives us a small edit with a visible success condition. [Try the overlay](https://255bits.github.io/patchling-examples/overlay.html) · [Seed config](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay/config.json)

Imagine testing that edit by checking only whether a file changed. In a replay of 200 deliberately difficult model patches, the benchmarked revision of `smartapply` produced the exact expected files 161 times, wrote wrong output 12 times and refused 27 patches. Its local Qwen2.5-Coder-1.5B-Instruct fallback ran on 36 of the 200. The sample combines 43 archived attempts and 157 controlled edits. The title edit lets us test that distinction in a few lines of JavaScript. [Benchmark results and scoring](https://github.com/255BITS/patchling/blob/df5241814a6def932995679537a58686d6612302/benchmark/rescued/README.md)

## Replay a diff with a stale line number

Suppose a model read an earlier version of this config. Its diff puts the title on line 29, but the current file has it on line 2. The title and the adjacent subtitle still match. We can isolate what happens at apply time by writing that diff down once and replaying it. The example below uses a two-field excerpt of the overlay config.

With Node 24.22.1, open an empty directory and run `npm install patchling@0.3.2`. Save this as `overlay.mjs` and run `node overlay.mjs`.

```js
import assert from 'node:assert/strict';
import { applyDiff } from 'patchling';

const config = { title: 'MIKKEL GARCIA', subtitle: 'TECH CONFLUENCE' };
const asFile = value => JSON.stringify(value, null, 2) + '\n';
const files = { 'config.json': asFile(config) };
const diff = `--- a/config.json
+++ b/config.json
@@ -29,2 +29,2 @@
-  "title": "MIKKEL GARCIA",
+  "title": "NIGHT SHIFT",
   "subtitle": "TECH CONFLUENCE"
`;

const result = applyDiff(files, diff);
assert.equal(result.changed, true);
assert.deepEqual(result.files, {
  'config.json': asFile({ ...config, title: 'NIGHT SHIFT' }),
});
assert.equal(files['config.json'], asFile(config));
console.log('Renamed the title and preserved the subtitle.');
```

The space before the subtitle in the diff marks it as context. The applier looks for the old title and the subtitle together. A matching block gives it a location even when the line number is stale. The second assertion checks the whole output file map, so a stray file or a second edit would fail the example. The third checks that the input still holds the original file. [Hunk matching](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/src/applydiff.js#L277-L345) · [File map handling](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/src/applydiff.js#L357-L406)

## Change a context line

For a second run, change only the subtitle **in `config`** to `AFTER HOURS`, leaving the diff as written. The first assertion now fails because `result.changed` is `false`. Inspect `result.files` and you’ll find the original title alongside the newer subtitle. The editor can keep rendering that original file while the user reviews the mismatch. [Matching and refusal](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/src/applydiff.js#L284-L329)

The studio adds generation around this same editing problem. A NanoGPT sign-in or API key enables the goal box’s run button. On a run, `generateDiff` takes a snapshot of the project plus the instruction, and `smartapply` tries to resolve each file, with a model fallback when its deterministic path fails. The studio checks whether you edited the project while the request was running before replacing the preview. A late response to “rename the title” could otherwise wipe out the subtitle you just typed. [Studio’s revision check and preview update](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay.html#L852-L902) · [Per-file application](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/src/gptdiff.js#L381-L437)

To replay the larger comparison on Linux, check out the benchmark revision and run `node benchmark/rescued/run.js` with Git and GNU patch installed. The runner uses recorded fallback responses and grades the files again. [Corpus and offline runner](https://github.com/255BITS/patchling/tree/df5241814a6def932995679537a58686d6612302/benchmark/rescued)

*Codex drafted this walkthrough and ran the example against the published JavaScript package.*
