# Can your local model rename a stream overlay without touching the subtitle?

In the Patchling overlay studio, open `config.json`, change `MIKKEL GARCIA` to `NIGHT SHIFT`, and hit **↻ replay**. The name changes on screen while `TECH CONFLUENCE` stays underneath. [G04 result pending. Insert the measured count, denominator, method and link to the frozen results here.] [Try the overlay](https://255bits.github.io/patchling-examples/overlay.html)

I work on Patchling. Here’s a small way to try the same edit with a model you already run. Give it the studio’s seed `config.json` and ask for a unified diff that changes only the title. Save the diff itself as `edit.diff` next to the original `config.json`. The hosted studio uses NanoGPT for generation. This replay uses your saved output and runs entirely in Node. [Seed config](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay/config.json) · [Studio’s model call](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay.html#L852-L879)

With `npm install patchling@0.3.2` in a scratch directory, save this as `replay.mjs` there and run `node replay.mjs`.

```js
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { applyDiff } from 'patchling';

const before = readFileSync('config.json', 'utf8');
const diff = readFileSync('edit.diff', 'utf8');
const result = applyDiff({ 'config.json': before }, diff);
const expected = { 'config.json': before.replace('MIKKEL GARCIA', 'NIGHT SHIFT') };
console.log(result.changed, isDeepStrictEqual(result.files, expected));
```

`true true` means the applier made a change and the entire file map matches the expected single substitution. `true false` means it accepted a change you should inspect. This uses the deterministic applier, so you can replay the same output without paying for another generation. [Applier source](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/src/applydiff.js#L357-L406)

If yours misses, which model and quantization did you use, and what did the hunk look like? I’m curious whether the model picked the wrong line or described the right change in a format the applier couldn’t read.

<!-- Author note: intended for the pinned Bi-Weekly Project Showcase in r/LocalLLaMA. https://www.reddit.com/r/LocalLLaMA/comments/1y59hlv/biweekly_megathread_project_showcase/ -->
