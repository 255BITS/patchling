# Patchling

Patchling applies the edits a language model wrote, offline, including edits with wrong line numbers and sloppy context.

It is for people writing their own agent or editor. Pass it the model's diff and a map of paths to text. You get a new map back, and your files stay as they are until you save the result. If an edit does not fit, `applyAnchored` gives an error. Patchling reads unified diffs, `*** Begin Patch` envelopes and SEARCH/REPLACE blocks, and runs in JavaScript, Python and Rust.

[Which function to call](#which-function-to-call) · [How it compares](#how-it-compares) · [Browser playground](https://patchling.app) · [Python library and CLI](https://github.com/255BITS/patchling-py) · [Rust crate](rust/README.md) · [Example gallery](https://255bits.github.io/patchling-examples/gallery.html)

## Try it

Run `npm install patchling`, save this as `apply.mjs`, then run `node apply.mjs`. No API key is needed.

```js
import { applyAnchored, smartapply } from 'patchling';

const files = { 'settings.py': 'DEBUG = False\nTIMEOUT = 10\nRETRIES = 3\n' };

// The model got the line number and both row counts wrong.
const diff = `--- a/settings.py
+++ b/settings.py
@@ -40,9 +40,9 @@
 DEBUG = False
-TIMEOUT = 10
+TIMEOUT = 30
 RETRIES = 3
`;
const updated = applyAnchored(diff, files);
console.log(updated['settings.py'].includes('TIMEOUT = 30')); // true

// Now a context line is wrong too. applyAnchored refuses this. smartapply recovers it.
const sloppy = diff.replace('DEBUG = False', 'DEBUG = True');
const recovered = await smartapply(sloppy, files, { apiKey: '' }); // Empty key: no model call
console.log(recovered['settings.py'] === updated['settings.py']); // true
```

## Which function to call

Start with the first row. Move to the third if it refuses too many edits and you check the result.

| | JavaScript | Python | Rust |
| --- | --- | --- | --- |
| **Apply.** Offline, refuses an ambiguous edit | `applyAnchored(diff, files)` | `apply_anchored(diff, files)` | `apply_anchored(diff, &files)` |
| **Preview.** Same rules, a reason for each hunk | `planAnchored(diff, files)` | `plan_anchored(diff, files)` | `plan_anchored(diff, &files)` |
| **Recover more.** Offline, can edit the wrong place | `smartapply(diff, files, { apiKey: '' })` | `smartapply(diff, files, api_key="")` | No, see below |
| **Ask a model** if there is no local match. Sends code and can cost money | `smartapply(diff, files)` with a key | `smartapply(diff, files)` with a key | No |
| **Apply what fits.** Offline, reports on every hunk. After 0.3.7 and 0.9.10 | [`applyPartial(diff, files)`](#applypartialdifftext-files-opts---files-hunks-refusedpatch-) | `apply_partial(diff, files)` | No |
| **Strict.** Offline, differs by language | `applyDiff(files, diff)` returns `{ changed, files }` | `apply_diff(directory, diff)` **writes to disk**, returns `bool` | `apply_diff(diff, &files)` returns `Result` |

The first two rows give the same files or the same error code in all three languages. The [executor contract](docs/executor-contract.md) has the exact rules. Rust has a `smartapply(diff, &files)` too, but it is not a step up from `apply_anchored`. It needs exact row counts and repairs only one kind of stale context. Of the 200 recorded patches below it applied 68, against 83 for `apply_anchored`. It can edit the wrong place too.

### What each one promises

**`applyAnchored` refuses ambiguous edits.** If an edit fits two places you get an error, even when its line number points at one of them. It corrects line numbers. It corrects row counts too, except below a Git `index` line such as `index 1234567..89abcde`. Otherwise the quoted lines must match your file, with [a few narrow exceptions](docs/executor-contract.md#matching). One refused edit refuses the whole patch.

**`smartapply` recovers more but can edit the wrong place.** If the removed line occurs only once, it can edit that line when the diff quotes [another function or section](docs/alternatives.md#context-from-another-function) that is not in the file or is further down. It can also choose the nearest of several copies, or adapt names in the new lines to match your file.

With an empty key it applied 163 of 200 recorded model patches exactly, returned no wrong file and raised an error for the other 37. `applyAnchored` applied 83 and refused 117. Expect less on your own files. The engine was tuned on these patches, and patches with an unclear target were left out of the set. JavaScript 0.3.6 and Python 0.9.9 apply 67 of them with `applyAnchored`, and their `smartapply` edits the first copy under a bare `@@`. [How this was measured](docs/alternatives.md#patchling-on-the-recorded-patches)

Both compare text only. Look at the result and run your tests before you save it.

## How it compares

Other tools do this job well in many cases. Sources were checked on January 1, 2027. [The checks behind this table](docs/alternatives.md)

| Alternative | Choose it when | What differs |
| --- | --- | --- |
| [`git apply`](https://git-scm.com/docs/git-apply) | The patch came from Git, or you need renames, binary files or a three-way merge | By default it refuses context that does not match and row counts that are too large. If the counts are too small, it can [drop the rest of the edit and still report success](docs/alternatives.md#git-with-other-options). `--recount` with `-C1` or `-C0` recovers many model patches too. `-C0` ignores the context. |
| Whole-file rewriting | Files are short | There is no patch to fit. The model has to return every line, which [Aider's docs](https://aider.chat/docs/more/edit-formats.html) call slow and costly, and it can change other lines. We have not measured models that write their own edits this way. |
| Search-and-replace tools, such as [Claude's text editor tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/text-editor-tool) | Your model copies the old text exactly | The old text must match exactly, including spaces. Your code has to check that it occurs once. Patchling also reads SEARCH/REPLACE blocks. |
| [OpenAI's `apply_patch`](https://developers.openai.com/api/docs/guides/tools-apply-patch) with the Agents SDK helper `applyDiff` | You use OpenAI models through that SDK | The helper tolerates only whitespace differences. If a hunk under a bare `@@` fits two places, [it edits the first](docs/alternatives.md#one-edit-two-places). `applyAnchored` refuses it. |
| [mpatch](https://github.com/romelium/mpatch) | You want a command, a Rust library or Python bindings with adjustable fuzziness | The closest alternative, also offline. By default it accepts a place that is 70% similar and lets the line number choose between equal copies. `smartapply` can accept less. mpatch also expands `... existing code ...` in SEARCH/REPLACE blocks. We have not published a comparison on the same patches. |
| Hosted fast-apply models, such as [Morph](https://docs.morphllm.com/models/apply) and [Relace](https://docs.relace.ai/docs/instant-apply/quickstart) | Your model writes shortened snippets with `// ... existing code ...` | Your code goes to a service that [charges per token](https://openrouter.ai/morph/morph-v3-fast). Patchling cannot expand such snippets. We have not measured either service. |

### When not to use Patchling

- Your coding agent already edits files reliably. You do not need a second tool.
- Your model writes shortened snippets. Patchling reads a code block with a path as the whole file, so `// ... existing code ...` would replace the code it stands for. mpatch expands such comments in SEARCH/REPLACE blocks, and hosted fast-apply models expand them too.
- You need renames, binary patches or file modes. Patchling refuses the first two and ignores modes.
- You want proof that an edit is right. Patchling only compares text, and `smartapply` can edit the wrong place.

## Choose a runtime

| Runtime | Start here | What you get |
| --- | --- | --- |
| JavaScript | `npm install patchling` | Browser and Node ES modules, streaming, model repair, relevance filtering and review components |
| Python 3.10+ | `python -m pip install patchling` | [Sync and async APIs](https://github.com/255BITS/patchling-py/blob/main/docs/api.md), filesystem tools, CLI and MCP server |
| Rust | [`cargo add patchling`](rust/README.md) | Native in-memory patch application, injected model clients and optional HTTP generation |

This guide covers Patchling 0.3.7. Run `npm ls patchling` to check the installed version. JavaScript uses zero runtime dependencies for the core. For Node, use the version in [`.nvmrc`](.nvmrc) or a supported range from [`package.json`](package.json).

From this checkout, run `node examples/review.mjs` for a [two-file edit](examples/review.mjs) with a recorded model answer. It checks the target paths and exact output. The [Python example](https://github.com/255BITS/patchling-py/blob/main/examples/usage_example.py) makes the same edit. Try `cargo run --manifest-path rust/Cargo.toml --example apply` for a native Rust example.

## Generate a proposal

Set `PATCHLING_LLM_API_KEY` for [NanoGPT](https://nano-gpt.com/) or supply a compatible endpoint and model in [configuration](#configuration). Generation sends the selected text and goal to that provider. A difficult hunk may also send a file or excerpt for repair. Keep secrets out of the input. With a key configured, `node examples/review.mjs --live` makes a real generation request and checks the result locally.

```js
import { buildEnvironment, generateDiff, parseDiffPerFile, smartapply } from 'patchling';

const files = { 'greet.py': 'print("Hello")\n' };
const diff = await generateDiff(buildEnvironment(files), 'Change Hello to Goodbye');
const targets = parseDiffPerFile(diff);
if (targets.length !== 1 || targets[0][0] !== 'greet.py') {
  throw new Error('Expected a patch for greet.py only');
}
const preview = await smartapply(diff, files);
console.log(diff, preview['greet.py']);
```

Review the resulting text before accepting a model repair. Pass `{ apiKey: '' }` to `smartapply` to [stay local](#local-only), and use [`smartapplyDetailed`](#smartapplydetaileddifftext-files-opts) for per-file outcomes.

### Direct OpenAI from Node

Set `OPENAI_API_KEY` on the server. Pass `openAIOptions()` to each operation
that should use OpenAI. It selects `https://api.openai.com/v1` and defaults to
`gpt-6-luna`. The options contain a secret. Keep them out of logs and browser bundles.

```js
import { buildEnvironment, generateDiff, openAIOptions, smartapply } from 'patchling';

const files = { 'greeting.txt': 'Hello!\n' };
const generate = openAIOptions({ model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' });
const repair = openAIOptions({ reasoningEffort: 'none' });
const diff = await generateDiff(buildEnvironment(files), 'Translate into French', generate);
const preview = await smartapply(diff, files, repair);
```

You can pass separate options to `filterRelevant` and `smartapplyDetailed` too.
Local matches still avoid a repair request. Choose an effort supported by the
selected model. Setting `OPENAI_API_KEY` alone leaves the NanoGPT defaults intact.
See the [Rust example](rust/MODELS.md#direct-openai) for native applications.

### Background proposals

For a generation that might outlast one connection, add `openAIBackground: {}`
to the options for `generateDiff`. This sends one OpenAI Responses request and
polls the same ID until completion. Use the returned diff with the normal
review or apply flow. Filtering and repair ignore this setting.

```js
import { buildEnvironment, generateDiff, openAIOptions } from 'patchling';

const diff = await generateDiff(buildEnvironment({ 'a.txt': 'Hello!\n' }), 'Translate into French', {
  ...openAIOptions({ model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' }),
  openAIBackground: { completionWindow: '2h' },
});
```

Use `soonest` (default) for a regular job. The `2h` and `8h` targets select
Standard processing for [eligible discounted requests](https://developers.openai.com/api/docs/guides/background).
The default deadline covers submission and polling for the selected window
plus 30 minutes. Set `openAIBackground.timeoutMs` to override the entire deadline.
The example requires direct OpenAI credentials on the server. Background mode
does not accept `onToken` or a custom `callLlm`.

OpenAI temporarily stores responses for polling, even with `store: false`.
An abort signal or timeout stops the local wait. A paid proposal may still
be running. Starting generation again submits a new request. Patchling never
repeats the POST or falls back to another tier.

### Reconnect to an accepted proposal

The development build exposes `openAIBackground.onAccepted` and
`reconnectOpenAIDiff`. Run these on a trusted server with direct OpenAI
credentials. Pass your own private storage callback. Patchling waits for
it before the first poll or before returning an immediately completed job.

```js
import { generateDiff, openAIOptions, reconnectOpenAIDiff } from 'patchling';

export function propose(environment, goal, savePrivateId) {
  return generateDiff(environment, goal, {
    ...openAIOptions({ model: 'gpt-6.3-astra' }),
    openAIBackground: { onAccepted: savePrivateId },
  });
}

export async function recover(savedId) {
  const { diff, totalTokens } = await reconnectOpenAIDiff(savedId, openAIOptions());
  return { diff, totalTokens };
}
```

Before submitting, record the model, start time, phase, request fingerprint
and source hashes in your own store. Atomically associate the private ID
with that record. Keep the ID out of logs. If a process stops without a
saved ID, check provider history before choosing to spend again.
`recover` uses GET only. Pass `signal`, `timeoutMs` or `completionWindow`
in the second argument to `reconnectOpenAIDiff` to control the wait.
Count reported tokens once per original generation. As with `generateDiff`,
an empty `diff` means there was no usable fenced diff. Compare the saved
hashes to current inputs before reviewing or applying a retrieved diff.

### Browser and development setup

Use the package name with a bundler or an import map. For a direct CDN import, copy the pinned URL from [Docs & install](https://patchling.app/#get). Browser bundles work without Node shims for the optional disk cache.

```js
import { generateDiff, smartapply } from 'patchling';
```

From a checkout, import `./src/index.js` or run `python3 -m http.server 8000 --bind 127.0.0.1` in the repository root.

- Open [the playground](http://localhost:8000/landing/) for recorded samples. **Run sample** works without a key. Each sample keeps its own edits while the page stays open. **Undo** reverts the last file change and keeps any newer goal you typed. **Restore sample** resets the goal and files. You can undo that reset.
- Open [the sandbox](http://localhost:8000/) for the local source build. **Generate diff** lets you review a patch. **Apply displayed diff** uses that same patch on a copy. Editing the goal, model or files cancels pending work and clears the old result.

Live runs send your input to NanoGPT. Generation, filtering and repair can incur separate charges. In the playground, Enter on a custom goal moves to the live controls. Choose **Run live** to send it. Signing in reloads the page. To keep a draft, paste a key instead. The playground saves its key in browser storage until you sign out. The sandbox keeps its key in memory until sign-out or reload.

The playground shares its saved key across tabs on the same origin. Saving a key or signing out in one tab cancels an earlier sign-in, even if the other tab is still at NanoGPT. When you return, check the account panel under **Run live with NanoGPT**. You can sign in again there.

Run the offline suites with the following commands.

```sh
npm ci
npm test
npm run test:ui
node examples/review.mjs
cargo test --locked --all-features --manifest-path rust/Cargo.toml
```

### Model selection

**[Hy4 Flash](https://nano-gpt.com/models/text/tencent/hy4-flash)** (`tencent/hy4-flash`) is the default for generation, repair and relevance checks. It accepts text and images. Filtering asks for short answers with reasoning turned off. The playground also offers Qwen4 35B A3B and Inkling 2 Mini. Compare the input and output prices before making a paid request.

To keep the previous model, set `PATCHLING_MODEL=xiaomi/mimo-v2.6-flash` and `PATCHLING_FILTER_MODEL=xiaomi/mimo-v2.6-flash`. An explicit `model` option wins. The [December 3 benchmark](#model-benchmark) predates this change and did not test Hy4 Flash.

Check the [NanoGPT catalog](https://nano-gpt.com/models/text) for available IDs. Maintainers can refresh the [December 13 snapshot](test/fixtures/demo-models.json) using `node scripts/refresh-demo-models.mjs` followed by `npm test`. The script reads public metadata and sends no prompts.

The playground stores your diff, repair and filter model choices separately. It snapshots the mode and models at the start of each run. Changes apply to the next run. Model catalogs retry after temporary failures
and reload when the saved credential changes.

OpenAI-compatible streaming completions must include `[DONE]` or a successful terminal finish
reason. A truncated stream, malformed JSON data, or text received after the
terminal choice raises `IncompleteCompletionError`. The same error covers
length limits, filtering, explicit errors, cancellations and requests to use a tool on streaming and non-streaming paths.
Tokens may already have reached `onToken`, so publish file changes only after
the completion promise resolves. Partial streams are not automatically retried,
avoiding replay of a possibly billed request.

Disk-backed relevance caches retain version-1 JSON and coordinate updated
Node/Python writers through a persistent `.lock/` sidecar directory. Published
npm `patchling <=0.3.1` and Python `patchling <=0.9.4` ignore the claims and can
overwrite newer entries: use separate cache files or disable disk caching while
any older writer remains active. Stop writers before copying an old cache to a
new path. Merging the JS fix does not upgrade installed npm clients. See
[cache coordination and compatibility](https://github.com/255BITS/patchling/blob/main/CACHE_PROTOCOL.md)
for lock recovery and timeout behavior. Browser and memory-only caches keep
their existing behavior.

## Review changes in an app

Import `patchling/element` for the custom element or `patchling/react` for the hook.
The element works with native ES modules. React 18+ is an optional peer for the hook.

```html
<describe-change></describe-change>
<script type="module">
  import 'patchling/element'; // resolve with your bundler or import map

  const editor = document.querySelector('describe-change');
  editor.files = { 'greeting.txt': 'Hello\n' };
  editor.goal = 'Greet the reader in Italian';
  editor.options = { apiKey: userProvidedKey };
  editor.addEventListener('patchling-change', ({ detail }) => {
    renderProject(detail.files); // detail.action is "apply" or "undo"
  });
</script>
```

The element inherits the surrounding text style. Use the CSS properties `--patchling-accent` and `--patchling-on-accent` to set the primary button’s background and text colors. `--patchling-edge` controls input and button borders.

`usePatchling(initialFiles, options)` owns the file map for the lifetime of the
component. Render from `files` and call `setFiles(nextFiles)` for manual edits.

```jsx
import { useRef, useState } from 'react';
import { usePatchling } from 'patchling/react';

const code = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '20rem', overflow: 'auto' };
const messages = {
  idle: 'Ready.', generating: 'Generating the diff…', preparing: 'Preparing the preview…',
  review: 'Review the diff and proposed files.', applied: 'Changes applied.', undone: 'Changes undone.',
};

function Editor({ initialFiles, apiKey }) {
  const [goal, setGoal] = useState('');
  const feedback = useRef(null);
  const edit = usePatchling(initialFiles, { apiKey });
  const busy = edit.status === 'generating' || edit.status === 'preparing';
  async function generate() {
    await edit.generate(goal);
    // When Stop disappears, keep keyboard focus here unless the user moved on.
    if (document.activeElement === document.body) feedback.current?.focus();
  }
  function finish(action) {
    feedback.current.focus();
    action();
  }
  return <>
    <label>Describe a change <input value={goal} onChange={e => {
      setGoal(e.target.value);
      edit.discard();
    }} /></label>
    <button disabled={busy || !goal.trim()} onClick={generate}>
      {edit.proposedFiles ? 'Generate a new diff' : 'Generate diff'}
    </button>
    {busy && <button autoFocus onClick={() => finish(edit.discard)}
      onFocus={() => feedback.current?.scrollIntoView({ block: 'nearest' })}>Stop</button>}
    <p ref={feedback} tabIndex={-1} role="status" style={{ overflowWrap: 'anywhere' }}>
      {edit.error || messages[edit.status]}
    </p>
    {edit.diff && <pre style={code} role="group" aria-label="Diff" tabIndex={0}>{edit.diff}</pre>}
    {edit.proposedFiles && <section>
      <details>
        <summary>Proposed files</summary>
        <pre style={code} role="group" aria-label="Proposed files" tabIndex={0}>{JSON.stringify(edit.proposedFiles, null, 2)}</pre>
      </details>
      <button onClick={() => finish(edit.apply)}>Apply changes</button>
      <button onClick={() => finish(edit.discard)}>Discard</button>
    </section>}
    <button disabled={!edit.canUndo || busy || !!edit.proposedFiles} onClick={() => finish(edit.undo)}>Undo</button>
    <h2>Current files</h2>
    <pre style={code} role="group" aria-label="Current files" tabIndex={0}>{JSON.stringify(edit.files, null, 2)}</pre>
  </>;
}
```

Both adapters stream the model response into `diff` while generating. Once
generation finishes, they extract the diff and run `smartapply` in memory.
The approval view includes the exact proposed files, including any model
repair. Generation and repair may incur charges before the review opens.
Approval installs that snapshot without another model call. Undo restores the previous file map.
Changing files invalidates a pending preview and undo. Starting another
request, discarding, or removing the UI invalidates outstanding results.
Changing the API key or provider URL also discards a
pending change. The element and the React example move keyboard focus to
**Stop** while waiting, then to the result if you stayed on that control.
When you load a different project, pass its files explicitly.

Pass `generateDiff` options through `options`. The key, endpoint, model and token
limit also apply to `smartapply`. Use `options.apply` for overrides such as a
separate repair model. Assign credentials through JavaScript properties.

## Model benchmark

Each model received the same 30 small code, JSON, SVG and Markdown edits. A pass required the complete file map to match the expected result after generation and any repair.

Patchling JS · NanoGPT transformations · 2026-12-03 UTC

| NanoGPT model | Applied and correct | Repair calls | Billed USD | List-price USD¹ | Median time² |
| --- | --- | --- | --- | --- | --- |
| google/gemini-3.1-flash-lite | 30/30 (100.0%) | 0 | $0.00490 | $0.00516 | 1.95 s |
| minimax/minimax-m3.1-flash | 30/30 (100.0%) | 0 | $0.00000 | $0.00648 | 2.21 s |
| openai/gpt-5.4-nano | 30/30 (100.0%) | 0 | $0.00580 | $0.00611 | 3.20 s |
| xiaomi/mimo-v2.6-flash | 30/30 (100.0%) | 0 | $0.00000 | $0.00157 | 2.52 s |
| deepseek/deepseek-v4.1-flash-1017 | 29/30 (96.7%) | 1 | $0.00000 | $0.00166 | 1.76 s |
| z-ai/glm-5.3-flash | 27/30 (90.0%) | 0 | $0.00000 | $0.00599 | 8.29 s |
| qwen/qwen3-coder-next | 25/30 (83.3%) | 2 | $0.00000 | $0.00244 | 2.15 s |
| meta-llama/llama-3.3-70b-instruct | 18/30 (60.0%) | 7 | $0.00000 | $0.00092 | 3.59 s |

¹ Costs cover all 30 tasks and repairs. Billed amounts reflect this account’s coverage. List price uses reported tokens at catalog rates. ² Median elapsed time includes failures.

[Method and rerun instructions](benchmark/models/README.md) · [Per-task measurements](benchmark/models/results/2026-12-03.jsonl)

## Configuration

Configuration comes from environment variables (Node) or `setEnv(...)` overrides (browser). OAuth sign-in sets the API key override for you.

The built-in client checks for a key before sending a request. Pass an empty `apiKey` to ignore a configured key for one call. This makes [`smartapply` local only](#local-only). In 0.3.3, a missing key can still send your prompt to the provider.

In versions after 0.3.7, a key from the environment or `setEnv` goes only to the built-in client. Your own `callLlm` gets `apiKey` if you pass one, and so does the built-in `callLlm` with a `fetchImpl`.

| Variable | Purpose | Default |
| --- | --- | --- |
| `PATCHLING_LLM_API_KEY` | NanoGPT API key (`sk-nano-…`) | — (required for live calls) |
| `PATCHLING_LLM_BASE_URL` | OpenAI-compatible base URL | `https://nano-gpt.com/api/v1/` |
| `PATCHLING_MODEL` | Generation and repair | `tencent/hy4-flash` |
| `PATCHLING_FILTER_MODEL` | Cheap model for `filterRelevant` | `tencent/hy4-flash` |

```js
import { setEnv } from 'patchling';
setEnv('PATCHLING_LLM_API_KEY', 'sk-nano-…'); // browser, no process.env
```

## Sign in with NanoGPT (OAuth 2.0 + PKCE)

`src/oauth.js` implements the [NanoGPT OAuth PKCE flow](https://nano-gpt.com/blog/sign-in-with-nanogpt-oauth-pkce) using Web Crypto. Serve your app over HTTPS or localhost and allow session storage. Resolve `patchling/oauth` with a bundler or import map. Process the callback on page load and start registration only on a click.

```html
<button id="signin" disabled>Sign in with NanoGPT</button>
<p id="account" role="status"></p>
<script type="module">
  import { registerClient, beginSignIn, completeSignIn } from 'patchling/oauth';

  const button = document.querySelector('#signin');
  const status = document.querySelector('#account');
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = 'Opening NanoGPT…';
    try {
      const redirectUri = location.origin + location.pathname;
      const { client_id } = await registerClient({ clientName: 'My App', redirectUri });
      await beginSignIn({ clientId: client_id, redirectUri });
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  };

  try {
    button.hidden = !!(await completeSignIn());
    status.textContent = button.hidden ? 'Signed in' : 'Signed out';
  } catch (error) {
    status.textContent = error.message;
  }
  button.disabled = button.hidden;
</script>
```

The redirect reloads the page, so save drafts first. `completeSignIn()` returns `null` on an ordinary visit. On success it sets the in-memory `PATCHLING_LLM_API_KEY` override for this module instance. Clear it with `setEnv('PATCHLING_LLM_API_KEY', undefined)` when signing out. For repeat sign-ins you can reuse the registered client ID for the same redirect URI. The package also exports `generatePkce`, `buildAuthorizeUrl`, `exchangeCodeForToken` and `generateCodeChallenge`.

Changing or clearing the key with `setEnv` while the token request is pending invalidates that reply. Applications that persist credentials across tabs need to check for changes during the redirect as well. The playground uses a random marker to identify a pending sign-in across tabs and keeps the OAuth state and verifier in the original tab.

## API

Pass an `AbortSignal` as `opts.signal` to `generateDiff`, `smartapply`, or `filterRelevant`. Aborting rejects the operation with `AbortError`, closes active streams, and stops queued requests and retries. Injected model clients receive the same signal so they can cancel their own work.

### `buildEnvironment(files, opts?) → string`

The builder estimates the token count of the serialized environment, including filenames, headers and separators, after applying any relevance decisions. The estimate is one token per four Unicode code points, rounded up. Allow room in your model's context window for instructions, the task and the response.

```js
import { buildEnvironment } from 'patchling';

const files = { 'greet.py': 'print("Hello")\n' };
const environment = buildEnvironment(files, {
  tokenBudget: 32_000,
  onTokenEstimate: tokens => console.log(`Environment: ${tokens} estimated tokens`),
  onOverBudget: 'error',
});
```

The default budget is 128,000 tokens. Exceeding it calls `console.warn` and returns the full environment. Set `onOverBudget: 'error'` to throw a `RangeError`, or `tokenBudget: null` to disable the limit. The optional callback receives the estimate before any warning or error. To reduce the size, pass the decisions from `filterRelevant` or build from its `result.files`.

### `generateDiff(environment, goal, opts?) → Promise<string>`
Builds the prompt, calls the provider and returns the text extracted from fenced `diff` blocks. A complete response with no such block can return an empty string. Check `parseDiffPerFile(diff)` and the actual changes before reporting success. An unrecognized diff can leave the original text unchanged.

- `opts.model`, `opts.temperature`, `opts.maxTokens`, `opts.apiKey`, `opts.baseUrl`, `opts.prepend`, `opts.images`
- `opts.onToken` receives raw text chunks over an OpenAI-compatible stream. Use the final returned diff for review. A stream can end in an error after partial text arrives.
- For GPT-6 models at `https://api.openai.com/v1`, Patchling omits temperature and sends `maxTokens` as `max_completion_tokens`. That limit includes reasoning tokens. Other providers keep their own request format.
- With the direct `https://api.anthropic.com` endpoint, generation and filtering use the non-streaming Messages API. That request omits `reasoning_effort`. Compatible proxy URLs stay on the configured chat endpoint.
- `opts.callLlm` — inject a custom/mock completion client (used heavily in tests).
- `opts.onUsage` — optional callback invoked with `{ promptTokens, completionTokens, totalTokens }` after the LLM call completes, so callers can surface cost/usage without changing the `Promise<string>` return type.

### `filterRelevant(files, task, opts?) → Promise<Result>`

To select files with [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions), use this on a server with `OPENAI_API_KEY`. This sends the task and each eligible file or preview to GPT-6 Luna and can incur charges.

```js
import { filterRelevant } from 'patchling';

const source = { 'color.txt': 'red\n', 'shape.txt': 'circle\n' };
const selected = await filterRelevant(source, 'Change the color to blue', {
  api: 'decisions', threshold: 0.1, cache: 'scores.json',
});
for (const d of selected.decisions) console.log(d.path, d.probability, d.decision);
```

Decisions keeps scores at or above `threshold` (0 through 1, default 0.1). A lower threshold retains more context. Refusals and invalid answers retain the file without caching. Valid scores can be reused at new thresholds across JavaScript and Python. Use `apiKey` to supply an explicit OpenAI key. The endpoint and model are fixed. Omit chat-specific `reasoningEffort` and `maxOutputTokens` overrides. A custom `callLlm` receives the Decisions body plus the caller's signal. See the [comparison with chat](https://github.com/255BITS/patchling-py/tree/main/bench/relevance#compare-openai-file-selection).

The default chat filter uses the options below.
Opt-in pass for a large file map. The filter sends each eligible file or preview and the task to a model. It keeps a “yes” and also keeps an uncertain answer for review. `result.files` retains the full contents in input order. An empty map lets `generateDiff` work from the goal alone, for example to create a new file. Apply to the full original map to keep untouched files.

```js
import { filterRelevant, buildEnvironment, generateDiff, smartapply } from 'patchling';

const files = { 'a.py': 'def hello(): pass\n', 'menu.md': 'Soup\n' };
const task = 'Rename hello to greet';
const result = await filterRelevant(files, task, {
  // model: 'tencent/hy4-flash',            // PATCHLING_FILTER_MODEL, else this default
  concurrency: 8,                           // max in-flight calls
  // cache: null,                           // omit for a fresh in-memory cache; a path string persists it
  // maxBytes: 200000,                      // 0 or null disables
  // maxTokens: 12000,                      // input-token cap; 0 or null disables
  // onOversize: 'truncate',                // include | exclude | truncate
  // onBinary: 'exclude',                   // include | exclude | truncate
  onDecision(d) { console.log(d.path, d.failedOpen ? 'keep?' : d.decision); },
});
if (result.failedOpen) throw new Error('Review uncertain decisions before generating.');
const diff = await generateDiff(buildEnvironment(result.files), task);
const next = await smartapply(diff, files);
```

- `opts.model`, `opts.apiKey`, `opts.baseUrl` — same key and base URL resolution as `generateDiff` (`PATCHLING_LLM_API_KEY`, `PATCHLING_LLM_BASE_URL`). The model falls back to `PATCHLING_FILTER_MODEL`, then `tencent/hy4-flash`.
- `opts.concurrency` — at most this many classifications in flight (default 8).
- `opts.cache` accepts a `RelevanceCache`, a `{ get, set }` object or a path for Node persistence. Omit it for a fresh in-memory cache. Set it to `null` or `false` to disable caching. Share a cache across calls with `createMemoryCache()`. Keys include prompt version 4, the model, effective reasoning effort, token budget, task, path and exact preview. Only definitive answers are cached. See the [shared cache protocol](CACHE_PROTOCOL.md) for cross-runtime behavior.
- `opts.maxBytes` — UTF-8 size cap (default 200000). `opts.maxTokens` — input-token cap (default 12000; `ceil(code points / 4)`, so a surrogate pair is one code point). `0` or `null` disables either limit. Token truncation keeps the first `maxTokens * 4` code points. Byte truncation stays on a UTF-8 code-point boundary.
- `opts.onOversize` and `opts.onBinary` — `include` (keep, no model call), `exclude` (drop, no model call), or `truncate` (ask about a preview). Defaults are `truncate` and `exclude`. A `yes` on a truncated preview still forwards the original text in `result.files`. An included binary file keeps the original bytes.
- `opts.ignore` — lockfiles and generated paths are excluded with `skippedReason: "ignored"`. Matching is case-insensitive. `**` crosses directories and `*` does not. `false` classifies every path. An array replaces the default list. The canonical list is `DEFAULT_IGNORE_PATTERNS`: `**/package-lock.json`, `**/yarn.lock`, `**/pnpm-lock.yaml`, `**/bun.lock`, `**/bun.lockb`, `**/npm-shrinkwrap.json`, `**/Cargo.lock`, `**/Gemfile.lock`, `**/poetry.lock`, `**/Pipfile.lock`, `**/composer.lock`, `**/go.sum`, `**/uv.lock`, `**/pdm.lock`, `**/flake.lock`, `**/pubspec.lock`, `**/packages.lock.json`, `**/Package.resolved`, `**/*.min.js`, `**/*.min.mjs`, `**/*.min.css`, `**/*.map`, `**/dist/**`, `**/build/**`, `**/.next/**`, `**/coverage/**`, `**/__pycache__/**`, `**/*.pyc`, `**/*.pyo`, `**/*.generated.*`. The same list is in `test/fixtures/parity/relevance.json`.
- `opts.maxOutputTokens` caps the completion at 1,024 tokens by default.
- `opts.reasoningEffort` defaults to `"none"` for `tencent/hy4-flash`, `xiaomi/mimo-v2.6-flash` and `xiaomi/mimo-v2.6-pro`, and `"low"` for other IDs. Pass `null` to omit it. If the provider returns a 4xx naming the parameter, the filter retries once without it. A 401, 402 or 403 always stops retries.
- `opts.retries` controls extra attempts with exponential backoff (default 2) after timeouts, HTTP 5xx and billing-reservation errors. Patchling also retries HTTP 429.
- HTTP 401, 402 or 403 stops new checks and sets `result.rejectedStatus`. Unchecked files are marked `failedOpen` and left uncached. Requests already in flight can finish.
- `opts.onDecision` — called as each file finishes, in completion order. `result.decisions` stays in input order.
- `opts.callLlm` — inject a mock client. When a file needs an uncached decision, the filter checks for a nonblank API key even with a mock. Pass a dummy `apiKey` in an offline test. The mock never gets a key from the environment.

Each decision is `{ path, decision, reason, raw, tokens, promptTokens, completionTokens, cached, skippedReason, error, failedOpen }`.

- `decision` is `"yes"` or `"no"`. After `<think>` / `<thinking>` blocks are stripped, the decision is a leading standalone `yes` or `no` (quotes, markdown bold, backticks, and an `Answer:` or `Decision:` prefix are wrappers, including when a reason follows, as in `**no** unrelated`). Any other wording, including a negated "no" later in the sentence, is malformed: the file is included, `failedOpen` is true, and the judgment is not cached. An empty answer, a non-string message content, and a thrown call do the same. `error` is set when the call throws or the answer is empty. `result.failedOpen` counts those files, and `formatFilterSummary` includes that count.
- Options are camelCase. Every patchling-py keyword in snake_case (`on_binary`, `max_bytes`, `skip_patterns`, `max_attempts`, `retry_backoff`, `sleep`, ...) throws a `TypeError` before any model call, naming the JS option: `skip_patterns` is `ignore`, `max_attempts: n` is `retries: n - 1`, `retry_backoff: s` (seconds) is `retryBaseMs: s * 1000`, and `sleep` is not supported in JS (pass `retryBaseMs: 0` in tests).
- `skippedReason` is `"binary"`, `"oversize"`, `"truncated"`, `"ignored"`, `"kept"`, `"budget"`, or `null`.
- `tokens`, `promptTokens`, and `completionTokens` are `0` when no model call was made. `reason` is a string. `failedOpen` is true only when the file was included without a definitive yes/no.
- `result.billedTokens` sums token counts for decisions that were not cache hits. Identical contents at different paths are separate calls.
- `buildEnvironment(files, { decisions })` keeps only `"yes"` paths. Passing the decisions array itself does the same. With no second argument, every file is included. `buildEnvironment(result.files)` is the same set.

Python (`filter_relevant` in [patchling-py](https://github.com/255BITS/patchling-py)) returns the same result. Its fields are snake_case: `max_bytes`, `max_tokens`, `on_oversize`, `on_binary`, `skipped_reason`, `prompt_tokens`, `completion_tokens`, `failed_open`. Prompt version 4, the prompt text, the cache-key encoding, the ignore list, and the code-point token estimate are the shared contract in `test/fixtures/parity/relevance.json`. The whole byte payload is validated as UTF-8. A leading BOM (U+FEFF) is kept. A truncated trailing sequence keeps its valid prefix only when the bytes present are a legal partial character (`0x61 0xC3` and `0x61 0xE0 0xA0` are `"a"`). A lead that cannot start a character (C0, C1, F5-FF), a continuation outside 80-BF, or a second byte outside its range (E0 is A0-BF, ED is 80-9F, F0 is 90-BF, F4 is 80-8F) takes the binary path, and so does any other invalid byte. Ignored paths are excluded before those bytes are decoded. A response that is not a chat-completion envelope, including non-string message content, fails that file open and is not cached.

On one Flask CLI task (2026-12-03, Flask `182ce3d`), `xiaomi/mimo-v2.6-flash` with Python prompt version 3 (patchling-py `7d8231a`) kept 19 of 224 files, including all 3 edit targets (100% recall and 15.8% precision). The filter used 341,519 tokens, 1.031× the 331,234-token full-tree prompt. [Labels, decisions, and method](https://github.com/255BITS/patchling-py/tree/main/bench/relevance#flask-routes-fixture).

### Skip relevance requests with `planSourceFilter`

When you know the source budget in advance, you can skip classification of required files and files too large to fit alongside them. The plan measures full UTF-8 text, even when you classify a short preview. Use the same eligible text snapshot, pins and budget for both steps.

```js
import { filterRelevant, planSourceFilter, selectSources } from 'patchling';

const files = { 'src/index.js': 'start();\n', 'src/routes.js': 'export const routes = [];\n' };
const options = { keep: ['src/index.js'], budgetBytes: 200_000 };
const { keepPaths, budgetExclusions } = planSourceFilter(files, options);
const result = await filterRelevant(files, 'Update the route planner', {
  api: 'decisions', keepPaths, budgetExclusions,
});
const selected = selectSources(files, result.decisions, options);
```

The plan is local. Only the filter can call the provider. You can also pass the two arrays of exact paths independently to either chat or Decisions. They must be disjoint. Local decisions have `skippedReason` set to `kept` or `budget`, cost zero tokens and leave cached votes untouched. Ignore, binary and oversize policies take precedence. A pin that conflicts with an exclusion fails before any request.

The plan also reports `requiredBytes` for the pins. It checks each optional file individually. Their combined size or a later uncertain answer can exceed the remaining space, so always run `selectSources` before generation. Check for an empty selection when no context fits. Replan and reclassify if the budget or pins change. Use a full filter pass instead when you want to try many budgets offline.

### `selectSources(files, decisions, { budgetBytes, keep })`

Use this optional step after filtering to limit how much source text goes into generation. It works offline with chat judgments and Decisions scores. Given the original eligible text snapshot `files` and a filter `result`, you can try different budgets without another request. The decisions below are written by hand. Normally pass `result.decisions`.

```js
import { buildEnvironment, selectSources } from 'patchling';

const files = { 'src/index.js': 'start();\n', 'src/routes.js': 'export const routes = [];\n' };
const decisions = [
  { path: 'src/index.js', decision: 'no' },
  { path: 'src/routes.js', decision: 'yes', probability: 0.8 },
];
const selection = selectSources(files, decisions, {
  keep: ['src/index.js'], // optional, exact input paths
  budgetBytes: 200_000,
});
const environment = buildEnvironment(selection.files);
```

Apply edits against the full snapshot. Selection reserves space for pinned files, local inclusion rules and uncertain answers. Other yes answers compete in decreasing probability order. Ties follow decision order, and unscored answers rank as zero. A file too large to fit is skipped so a smaller file can still fit. The resulting file map follows the original snapshot order.

Pass the complete decisions array. You can omit an entry for a pinned file if you have already checked that it may be included. A pin cannot override an explicit policy exclusion. Invalid or incomplete input, insufficient space for required files, and a positive selection with no room for any file throw an error. A confident all-no result may be empty.

`selection.sourceBytes` counts the UTF-8 bytes of each `File: <path>\nContent:\n<text>\n` entry, including the final LF reserved by the [Python CLI](https://github.com/255BITS/patchling-py). JavaScript joins the entries with newlines and omits the last LF. The budget covers whole sources even when the filter used previews. Allow room separately for instructions, images and output tokens.

### `smartapply(diffText, files, opts?) → Promise<{ path: content }>`
Applies a diff to an in-memory file map with per-file, LLM-assisted conflict resolution (runs files concurrently). Handles creation, modification, and deletion; `<think>…</think>` and reasoning preambles are stripped automatically. Returns a **new** map; deleted files are omitted.

JavaScript and Python both raise `SmartApplyError` when a model rewrite fails validation. For a parseable hunk, the rewrite must account for the requested removals and additions. A partial replacement can be refused even if every returned line looks plausible. Other lines must keep their text and order. For example, changing a setting and dropping an unrelated footer rejects the whole call, even if the setting could be recovered from the diff. The caller keeps the original file map.

A failed `smartapply` stops queued repairs and suppresses late stream tokens from other files. Requests already sent can still incur charges. Use `concurrency: 1` to process one file at a time.

A model rewrite of a nonblank file also fails if it is blank or contains less than half the expected non-whitespace text after the diff. Explicit file deletions bypass the model.

A creation can fill an empty file. Replaying an identical creation or deleting an absent file is a no-op. A creation that would overwrite other text or a deletion hunk that leaves unmatched content fails. A header-only deletion or an explicit `*** Delete File` directive removes its target without checking old text. Review those directives before applying untrusted patches.

The parser accepts Git-quoted UTF-8 paths, spaces, paired mnemonic prefixes, and ordered `Add File`, `Update File` and `Delete File` envelopes. See [what is refused](docs/executor-contract.md#accepted-formats), such as renames and binary patches. `parseDiffPerFile` can throw [`PatchError`](#patcherror) for conflicting paths or malformed sections. `applyDiff` returns the original content on failure. `smartapply` reports refused edits as `SmartApplyError`. Its `code` and `path` hold the `PatchError` values, or `null` if a model reply was rejected.

`smartapply` refuses unsafe paths unless the path is already a key of `files`. It never edits inside a `.git` directory.

- `opts.model`, `opts.apiKey`, `opts.baseUrl`, `opts.maxTokens`
- `opts.concurrency` — maximum files processed at once. Pass a positive integer. The default is 8.
- `opts.onToken` — `(text, path) => void` streaming callback for LLM-resolved files. Files stream concurrently, so calls for different files interleave; use the `path` argument to demultiplex. Files applied by the deterministic fast path emit no tokens.
- `opts.callLlmForApply` receives the hunk and its source excerpt when the fallback can locate the edit. Return the complete updated excerpt. The excerpt includes up to 60 lines on either side. If a location is ambiguous, the callback receives the original file and its full patch. `onToken` streams the model reply, and `smartapply` returns the assembled, checked file.
- `opts.localOnly`, in versions after 0.3.7, never asks a model, even with a key or a client of your own. An edit that no local step can place fails with the code `no_match` or `ambiguous`. In `smartapplyDetailed` only its file fails.
- `opts.forceLlm` sends the whole file directly to the model.

A missing `---` before `a/path` can be recovered when `+++ b/path` and a hunk follow. If the file has renamed a name since the patch was made, added lines follow the new name, but only if the old lines at that place show it. Explicitly replacing an identifier wins over that. References outside the changed lines stay untouched. Run project checks before saving the result.

These edits fail without a model request: one for a file that is not in `files` (`missing_file`), one whose added lines [may already be there](docs/executor-contract.md#matching) (`ambiguous`), and [a reply that stops in the middle of an edit](docs/executor-contract.md#incomplete-replies) or a whole file with a comment such as `// ... rest of the file unchanged ...` (`invalid_patch`).

#### Local only

`smartapply(diff, files, { apiKey: '' })` never sends a request, even if a key is configured. This is a supported mode since 0.3.4. It works in the browser and in Node, and `smartapplyDetailed` takes the same option.

If an edit has no local match, `smartapply` throws an error that asks for a key, and your map stays as it was. `smartapplyDetailed` marks that file `failed` and keeps the others. Review files marked `adapted` first, since a local repair was needed and the edit may be in the wrong place. `clean` is not proof either. An edit that fits two places can be `clean` at the nearest one. A `callLlmForApply` function that you pass yourself is still called. In versions after 0.3.7, `localOnly: true` also rules that out.

**Aider edit blocks.** Pass a relative path on its own line, followed by a fenced SEARCH/REPLACE block or the complete file in a code fence. Wrap a path with spaces or [unusual characters](docs/executor-contract.md#path-lines) in backticks. `app/[id]/page.tsx` needs none.

    src/config.py
    ```python
    <<<<<<< SEARCH
    timeout = 10
    =======
    timeout = 30
    >>>>>>> REPLACE
    ```

Blocks for a file run in order. SEARCH matches whole lines exactly first, then allows a uniform indentation shift and trailing spaces or tabs. A missing or ambiguous match raises `SmartApplyError`. An empty SEARCH creates a missing or empty file. A whole-file block replaces the named file with the exact text between its fences, including its final line ending.

### `smartapplyDetailed(diffText, files, opts?)`

Use the same options as `smartapply` to keep successful edits when another file fails.

```js
import { smartapplyDetailed } from 'patchling';

const files = { 'a.txt': 'old\n', 'b.txt': 'old\n' };
const diff = '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n'
  + '--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+other\n';
const { files: updated, results } = await smartapplyDetailed(diff, files);
for (const { path, status, error, code } of results) {
  if (status === 'failed') console.error(path, code, error); // b.txt already_exists …
}
console.log(updated); // { 'a.txt': 'new\n', 'b.txt': 'old\n' }
```

Sections targeting the same file run in order, using the previous section’s output. Each path has one outcome in order of first appearance. A failed section rolls back that file. `clean` means the patch applied directly,
`adapted` means deterministic recovery supplied the final content, and `llm` means
the model's rewrite was accepted. A `deleted` path is omitted from `updated`.
A `failed` path keeps its original content or stays absent if it was new.
The `error` field holds the failure message on failure and `null` on success.
`code` is the [`PatchError` code](#patcherror) of a patch refused locally, or `null`.

HTTP 401, 402 or 403 stops new model calls in that batch. Local edits still run, and already started requests can finish. A path needing a skipped repair gets status `failed` with the reason in `error`.

### `transform(files, goal, { verify, maxRounds, signal })`

Generate a diff, apply it in memory, and check the result. This example stops as soon as the generated file is valid JSON with the requested value.

```js
import { transform } from 'patchling';

const result = await transform({ 'config.json': '{}' }, 'Set the port to 8080', {
  maxRounds: 3,
  verify(files) {
    const config = JSON.parse(files['config.json']);
    if (config.port !== 8080) return 'Expected port 8080';
  },
});
if (result.verified) console.log(result.files['config.json']);
else console.error(result.log.at(-1).error);
```

`verify` receives a copy of the latest file map and can be async. Return `true` or `undefined` to pass. Return `false` or a diagnostic string, or throw an error, to request another round. Each retry uses the current files, the original goal and the latest failure. A `SmartApplyError` retries from the last applied files. Provider errors propagate.

`maxRounds` is a positive integer and defaults to 3. The result contains `files`, `verified`, and a `log` of `{ round, diff, error }` entries, numbered from 1. A passing round has `error: null`. On exhaustion, `verified` is false and `files` holds the last applied candidate. Use the optional `generate` and `apply` options objects to configure `generateDiff` and `smartapply` separately.

Pass a top-level `signal` to stop the whole loop. Aborting rejects with `AbortError`, including while waiting for `verify`, and prevents another round. If your verifier starts its own work, pass it the same signal to cancel that work too.

### `applyDiff(files, diffText) → { changed, files }`
Deterministic, no-LLM patch application (the strict "basic" applier). `changed` is `true` iff something was created, modified, or deleted; `files` is the updated map (equal to the input on failure — no partial writes).

```js
import { applyDiff } from 'patchling';

const files = { 'settings.py': 'TIMEOUT = 10\n' };
const diff = '--- a/settings.py\n+++ b/settings.py\n@@ -1 +1 @@\n-TIMEOUT = 10\n+TIMEOUT = 30\n';
const preview = applyDiff(files, diff);
if (!preview.changed) throw new Error('No change. Check the target and original text.');
console.log(preview.files['settings.py']); // TIMEOUT = 30
console.log(files['settings.py']);         // TIMEOUT = 10
```

A text hunk keeps the line endings of untouched rows. Added rows inherit the
local ending unless an LF-framed Git hunk carries explicit carriage returns.
A single blank line and a file with zero bytes remain distinct.


### `applyAnchored(diffText, files) → { path: content }`

Available since 0.3.6. Recover a well-formed unified hunk
with a wrong position, wrong counts or a narrowly identified gap in its
context. This API returns a fresh map, never calls a provider and throws
[`PatchError`](#patcherror) if any edit is unsafe, ambiguous or unresolved.

```js
import { applyAnchored } from 'patchling';

const snapshot = { steps: 'start\nready\n// Keep this note.\nold\nfinish\n' };
const change = '--- a/steps\n+++ b/steps\n@@ -90,4 +90,5 @@\n start\n ready\n-old\n+new\n finish\n';
const updated = applyAnchored(change, snapshot);
console.log(updated.steps); // The comment stays in place and old becomes new.
```

Each old span must be unique, ordered and disjoint. Deletions must
match exactly. The [matching rules](docs/executor-contract.md#matching) cover
comment gaps, hunks already applied, insertions that may be there already, and how a label or `*** End of File`
selects one of several copies.

`smartapply` and `smartapplyDetailed` also accept `{ anchoredContext: true }`
for local recovery before model fallback. They can still send unresolved
edits to a provider unless you add `localOnly: true`. See [Rust](rust/README.md#replay-a-saved-hunk-offline)
for the same offline matcher and the [Python CLI recovery guide](https://github.com/255BITS/patchling-py/blob/main/docs/recovery.md)
for private checkpoints, diagnostics and validators.

### `planAnchored(diffText, files) → AnchoredPlan`

Inspect a partial proposal offline. The `files` map updates only complete
files. Incomplete paths appear in `pending` and retain their original
contents in `files`. The `staged` map holds partial text for review.
Keep both maps private. A malformed patch or conflicting file operation
can throw [`PatchError`](#patcherror).

```js
import { planAnchored } from 'patchling';

const source = { labels: 'start\nLoad\nmenu\nLeave\nend\n' };
const diff = '--- a/labels\n+++ b/labels\n@@ -1,2 +1,3 @@\n start\n Load\n+Save\n'
  + '@@ -3,3 +4,3 @@\n menu\n-Exit\n+Quit\n end\n';
const plan = planAnchored(diff, source);
console.log(plan.pending);             // ['labels']
console.log(plan.hunks[1].reason);     // 'deletion_mismatch'
console.log(plan.hunks[1].source_line); // 4
console.log(plan.files.labels === source.labels); // true
```

`hunks` lists update decisions without the source text. Sections are
numbered per path, hunks per section. Positions start at one. Each range
is `[start, count]`. Here `Save` appears only in `staged.labels` and
shifts the unresolved block down one row. After review, resolve the
pending edit in the original input map and plan the same diff again.
[All fields and reasons](docs/executor-contract.md#plans)

### `applyPartial(diffText, files, opts?) → { files, hunks, refusedPatch }`

Apply every hunk that fits and get a report on each one. It works offline and
never changes `files`. Available in versions after 0.3.7.

```js
import { applyPartial } from 'patchling';

const files = { 'game.js': 'let speed = 1;\nlet lives = 3;\n' };
const reply = '--- a/game.js\n+++ b/game.js\n'
  + '@@\n-let speed = 1;\n+let speed = 2;\n@@\n-let score = 0;\n+let score = 9;\n';
const { files: updated, hunks, refusedPatch } = applyPartial(reply, files);
console.log(updated['game.js'].split('\n')[0]); // let speed = 2;
console.log(hunks.map(hunk => hunk.status));    // ['applied', 'refused']
console.log(hunks[1].reason, hunks[1].message); // no_anchor No single place in the file looks like the old lines.
if (refusedPatch) console.log(`These edits did not fit. Correct them:\n${refusedPatch}`);
```

| If a hunk does not fit | Use |
| --- | --- |
| Keep the others, and show the rest to a person or a model | `applyPartial` |
| Change nothing and throw an error | `applyAnchored` |
| Let a paid model repair it | `smartapply` |

`hunks` is empty if the reply has no edit. `refusedPatch` holds the refused hunks
as a patch for the returned files, or an empty string. `hunk.places` lists every line where a hunk could go, so you can
let the user choose if there are several.

`opts.accept` lists the ways in which a hunk may differ from the file. The default is
`['whitespace', 'names', 'context']`. Use `['whitespace']` to accept only exact
lines and other spacing, or `[]` for exact lines only. Add `'line_number'` for
inserted lines that only their line number can place.
[All fields, methods and reasons](docs/executor-contract.md#apply-what-fits)

### `PatchError`

A `SyntaxError` with a stable `code`, shared with the Python and Rust
packages. The message can change. `path` is the affected file or `null`. For
an unresolved hunk, `reason`, `section` and `hunk` identify it.

The codes are `invalid_patch`, `unsafe_path`, `missing_file`, `already_exists`,
`incomplete_deletion`, `no_match` and `ambiguous`.
[What each one means](docs/executor-contract.md#error-codes)

### Other exports
`PatchError`, `parseDiffPerFile`, `buildEnvironment`, `filterRelevant`, `planSourceFilter`, `selectSources`, `RelevanceCache`, `createMemoryCache`, `parseRelevanceAnswer`, `isBinaryContent`, `isIgnoredPath`, `countTokens`, `formatFilterSummary`, `dumpDecisions`, `PROMPT_VERSION`, `colorCodeDiff`, `swallowReasoning`, `stripBadOutput`, `extractDiffBlocks`, `callLlm`, `resolveApiKey`, `resolveBaseUrl`, `getEnv`, `setEnv`, and the `oauth` namespace.

- `applyPatchToFile(content, patch)` applies a single-file patch with the rules of `applyDiff`. It returns the new text, or `null` if refused.
- `stripThinkTags(text)` removes `<think>` blocks from a model reply.
- `callLlmForDiff`, `callLlmForApply` and `callLlmForApplyWithThink` are the model steps inside `generateDiff` and `smartapply`. **They always call the model.** Prefer the higher-level functions, which check the reply.
- Defaults: `DEFAULT_MODEL`, `DEFAULT_BASE_URL`, `DEFAULT_IGNORE_PATTERNS`, `FILTER_PROMPT_VERSION` (the same value as `PROMPT_VERSION`), `DEFAULT_FILTER_MODEL`, `DEFAULT_FILTER_MAX_BYTES`, `DEFAULT_FILTER_MAX_TOKENS`, `DEFAULT_FILTER_MAX_OUTPUT_TOKENS`, `DEFAULT_FILTER_REASONING_EFFORT` and `DEFAULT_FILTER_CONCURRENCY`.

## Differences from the Python package

- **No filesystem.** `applyDiff`/`smartapply` take and return a `{ path: content }` map rather than reading/writing a project directory.
- **Scope.** Use the Python package for `patchling` and `patchling-apply` on disk. The JavaScript APIs operate on a file map.
- **Dependency injection** replaces Python's `monkeypatch`: pass `callLlm` / `callLlmForApply` to test without a network.
- **`fetch` + Web Crypto** replace `openai`/`requests`/`tiktoken`. Relevance token counts use the same characters/4 estimate Python uses when tiktoken is absent. A disk-backed `RelevanceCache` is Node-only; the browser keeps the in-memory cache.

## Built with Patchling

More projects are in the [example gallery](https://255bits.github.io/patchling-examples/gallery.html).

### A playable example

[The Bells of Saltmere](https://255bits.github.io/patchling-saltmere/) is an Odin strategy RPG built with the Patchling CLI. [Apply the actual fireball patch](https://255bits.github.io/patchling-saltmere/#patch) in your browser. The example uses JavaScript’s `planAnchored` to apply 14 hunks to two files and verifies both results against the shipped source. No key is needed.

[Build a game that improves with each run](https://gptdiff.255labs.xyz/examples/saltmere/). Follow a battle clip and flow diagram, then [try two short scripts](https://github.com/255BITS/patchling-saltmere/tree/main/mini). The first defines a game. The second uses the last playtest to improve a copy. Compare two endings from the same starting point, then [explore the full source](https://github.com/255BITS/patchling-saltmere).

### Use cases

Each of these pages started as one sentence. A model wrote diffs for the training data, the network and the page. Patchling applied them, and a check tested each result. Select a picture to play with it in your browser. [See what each one is for](docs/use-cases.md) or [run the example](https://github.com/255BITS/patchling-examples/tree/master/particlegan).

| [Moving water for a game level](docs/use-cases.md#moving-water-for-a-game-level) | [Floor tiles for a dungeon](docs/use-cases.md#floor-tiles-for-a-dungeon) | [Firelight for a night scene](docs/use-cases.md#firelight-for-a-night-scene) |
| --- | --- | --- |
| [![A 3D water surface with sliders and export buttons](docs/images/particlegan-ocean.webp)](https://255bits.github.io/patchling-examples/particlegan/demos/ocean/) | [![Mossy stone tiles with sliders and save buttons](docs/images/particlegan-moss.webp)](https://255bits.github.io/patchling-examples/particlegan/demos/moss/) | [![A glowing pool of firelight with sliders and a download button](docs/images/particlegan-campfire.webp)](https://255bits.github.io/patchling-examples/particlegan/demos/campfire/) |

## Integration help

To report a bug, [open an issue](https://github.com/255BITS/patchling/issues)
with a small example of the original text, the patch and the expected result.

[255labs offers paid integration help](https://255labs.xyz/consulting/ai/ai-agents.html?project=patchling#contact)
for teams building coding agents. For example, a review step can preview edits
with `planAnchored`, show unresolved hunks and run `applyAnchored` on the same
input once the patch is resolved and approved.

## License

MIT
