# Patchling handoff: parallel `/goal` entries

Written 2026-12-02 from a read of `255BITS/patchling` (JS, `main` @ `9e08992`),
`255BITS/patchling-py` (`main` @ `037cdba`) and `255BITS/patchling-examples`
(`main` @ `ef5e4be`), their open PRs, npm/PyPI state, and the one production
consumer (nanoodle). Nothing here has been implemented. Each entry stands
alone: paste its `/goal` line into an agent, hand it the entry, done.

## Where things stand

- **The engine is good and well tested.** JS: 281 tests pass, 5 skipped.
  Py: 269 pass, 2 skipped (both run offline on 2026-12-02). The
  deterministic fast path applies 112/135 corpus file-patches with zero LLM
  calls and zero silent corruption (`benchmark/README.md`).
- **It has almost no users.** `patchling-py` has 5 stars, `patchling` 0,
  `patchling-examples` 0. GitHub code search found no outside repo importing
  it. The one production consumer is nanoodle, which vendors patchling
  **0.2.0** (`nanoodlecom/nanoodle` `vendor/patchling/VENDORED.md`, commit
  `eb16b43`), before most of the fast-path work.
- **Shipping is behind the code.** PyPI `patchling` is 0.9.4; `main` says
  0.9.5 (dated 2026-11-09) and the publish workflow is an open draft
  (patchling-py#37). npm is at 0.3.2. The `PATCHLING_` env rename is
  unreleased in both.
- **POSIWID read:** most recently merged PRs produced careful changelogs,
  cache-lock protocols and parity fixtures. That is what the system currently
  does. It does not yet produce users. The first wave below is weighted
  toward getting the engine in front of people and learning who wants it.
- **There is a paying category next door.** "Fast apply" (turning a
  model's sketchy edit into a correct file) is sold commercially today
  (e.g. Morph, Relace; verify current offers before quoting them).
  `smartapply`'s deterministic-first design is an open-source answer to
  that category. G04 and G05 test whether that is the wedge.

## Legend

- **Repo:** `JS` = 255BITS/patchling, `PY` = 255BITS/patchling-py,
  `EX` = 255BITS/patchling-examples, `NN` = nanoodlecom/nanoodle (not attached
  to this channel; needs access).
- **Size:** S (under half a day), M (one to two days), L (multi-day).
- **Kind:** 🚢 ships something users can touch · 🔎 teaches us about users ·
  🔧 engineering only.
- **Mikkel:** marks an entry that needs his yes, an account action, or his
  own outreach before it can finish. The agent prepares everything up to
  that point.
- Dependencies are listed only where real. Everything else runs in parallel.

## Suggested first wave (run all at once)

| # | Entry | Kind | Why now |
|---|---|---|---|
| G01 | Re-sync nanoodle to current patchling | 🚢 | The only production user runs a stale engine |
| G02 | Publish 0.9.5 to PyPI | 🚢 Mikkel | Fixes on `main` are invisible to `pip install` |
| G04 | "Rescued patches" benchmark vs `git apply` | 🔎 | Proves the wedge with real agent output |
| G06 | `patchling-mcp` server | 🚢 | Puts smartapply inside every agent harness |
| G10 | Landing analytics + contact path | 🔎 Mikkel | Today we cannot see a single visitor |
| G11 | Integrator target list + interview script | 🔎 Mikkel | Founder-led sales needs names |
| G30 | Close or land the stale PRs, one docs home | 🔧 | Nine open PRs, three docs URLs |

---

## A. Distribution and revenue

### G01 · Re-sync nanoodle's vendored engine
`/goal In nanoodlecom/nanoodle, replace vendor/patchling (patchling 0.2.0, commit eb16b43) with the current 255BITS/patchling src/*.js, keep the "Describe changes" composer and play/Customize flows working, and report deterministic-vs-LLM apply rates before and after on 20 real describe-a-change requests.`
- **Repo:** NN · **Size:** M · **Kind:** 🚢 · **Mikkel:** repo access + merge
- **Context:** `vendor/patchling/VENDORED.md` pins 0.2.0. Diffs against
  `src/`: `applydiff.js` ~780 changed lines, `gptdiff.js` ~120, `llm.js` ~84.
  `index.html` ~line 25343 loads `./vendor/patchling/index.js`; ~line 25402
  comments that patchling's default apply model is retired, so nanoodle
  passes `DESCRIBE_APPLY_MODEL` explicitly (still true after re-sync; JS
  `DEFAULT_MODEL` is now `deepseek/deepseek-v4.1-flash-1017`).
  `.claude/wf-app-builder.js` imports `esm.sh/gh/255BITS/gptdiff-js` (old name).
  Note `env.js` is new since 0.2.0 and `SmartApplyError` is now thrown where
  0.2.0 wrote the model's output.
- **Acceptance:** vendored files byte-match a tagged patchling release;
  `VENDORED.md` updated; nanoodle handles `SmartApplyError` with a visible
  message; before/after table in the PR.

### G02 · Publish patchling 0.9.5 to PyPI
`/goal Get patchling 0.9.5 (already on 255BITS/patchling-py main) onto PyPI through the Trusted Publishing workflow in draft PR patchling-py#37, and confirm pip install patchling==0.9.5 works on Python 3.10–3.13.`
- **Repo:** PY · **Size:** S · **Kind:** 🚢 · **Mikkel:** register the
  trusted publisher (owner `255BITS`, repo `patchling-py`, workflow
  `publish.yml`, environment `pypi`) and merge #37
- **Context:** PyPI shows 0.9.4. #37 builds wheel+sdist, runs the offline
  suite, skips already-published versions. Merging after setup publishes
  0.9.5 immediately.
- **Acceptance:** PyPI lists 0.9.5; `patchling --version` prints it from a
  clean venv; a GitHub release exists.

### G03 · Final `gptdiff` shim on PyPI
`/goal Publish a last gptdiff release on PyPI that depends on patchling, re-exports its API, keeps the gptdiff/gptpatch commands, and prints one deprecation line pointing to patchling.`
- **Repo:** PY (new `shim/` dir or separate repo) · **Size:** S · **Kind:** 🚢 · **Mikkel:** PyPI publish
- **Context:** PyPI `gptdiff` is frozen at 0.9.0, a standalone old copy.
  The README says "the `gptdiff` package still resolves during the
  transition", which is true only in the sense that 0.9.0 installs. Anyone
  who found it under the old name gets the old engine.
- **Acceptance:** `pip install gptdiff` pulls current patchling;
  `from gptdiff import generate_diff` works; warning names the new package.
- **Depends:** G02 (so the shim pins a published patchling).

### G04 · "Rescued patches" benchmark against real agent output
`/goal Build a corpus of at least 200 real failed or fuzzy patches emitted by coding agents and LLMs, measure git apply, patch --fuzz, patchling applyDiff and smartapply on it, and publish the table plus the corpus under benchmark/rescued/ in 255BITS/patchling.`
- **Repo:** JS · **Size:** L · **Kind:** 🔎 (and the core marketing asset)
- **Context:** `benchmark/diff-corpus.json` is LLM-generated and its own
  README warns some `expected` fields are wrong. Real failure modes come from
  agent transcripts: line-number drift, stale context, ellipsis context,
  `*** Begin Patch` blocks, SEARCH/REPLACE blocks (see G22). Sources: public
  SWE-bench model trajectories, Aider/OpenHands issue reports of failed edits,
  and our own `generateDiff` runs across 5+ models (G05 can share runs).
- **Acceptance:** each case has original, patch, hand-checked expected,
  provenance; `node benchmark/rescued/run.js` prints a per-tool table
  (correct / wrong / refused); README states the headline number.

### G05 · Cost and accuracy vs commercial fast-apply
`/goal Compare smartapply (deterministic first, cheap model fallback) against at least one commercial fast-apply API and a frontier model doing whole-file rewrite, on the G04 corpus, reporting accuracy, latency and $ per 1k applies, and write the result as a docs page.`
- **Repo:** JS (`docs/`) · **Size:** M · **Kind:** 🔎 · **Mikkel:** API keys / spend approval
- **Context:** this tells us whether "open-source fast apply" is a real
  position or whether the paid models are simply better. Check current
  vendors and prices at run time; do not rely on this doc's examples.
- **Acceptance:** reproducible script, table, a one-paragraph verdict.
- **Depends:** G04 corpus (can start on `benchmark/diff-corpus.json`).

### G06 · `patchling-mcp` server
`/goal Ship an MCP server (Python, stdio, installable with uvx patchling-mcp) exposing apply_patch(diff, paths|files), generate_and_apply(goal, paths) and filter_relevant(goal, paths) on top of patchling, with a README showing setup in Claude Code, Cursor and Codex.`
- **Repo:** PY (`patchling/mcp.py` + entry point) or new repo · **Size:** M · **Kind:** 🚢
- **Context:** `patchling-apply` (`patchling/gptpatch.py`) already does
  "standard patch first, smartapply fallback" on a directory; path safety
  exists (`resolve_within`, `UnsafePathError` in `applydiff.py`). An agent
  whose own edit failed can hand the diff to `apply_patch`. Deterministic
  path needs no key; the LLM fallback needs `PATCHLING_LLM_API_KEY`.
- **Acceptance:** tools callable from an MCP inspector; path traversal
  refused; listed in at least one public MCP registry (**Mikkel** approves
  the public listing).

### G07 · GitHub Action: comment-to-PR
`/goal Publish a GitHub Action (255BITS/patchling-action) where a maintainer comments "/patchling <goal>" on an issue or PR and the action runs patchling-py with --filter-relevant, then opens or updates a PR with the diff and the model's cost in the body.`
- **Repo:** new · **Size:** M · **Kind:** 🚢 · **Mikkel:** create repo, Marketplace listing
- **Context:** CLI flow is `patchling "<goal>" --apply` with
  `--filter-relevant`. Must only run for users with write access, read the
  key from a secret, and never run on forks' comments.
- **Acceptance:** works on a sample repo end to end; permission gating
  tested; README with a 30-second GIF.

### G08 · Obsidian plugin: "describe the change" across notes
`/goal Build an Obsidian community plugin that sends the active note (or a selected folder, filtered by filterRelevant) plus a plain-English goal through patchling, shows the diff for approval, and writes the accepted changes back to the vault.`
- **Repo:** new · **Size:** L · **Kind:** 🚢
- **Context:** this is the landing page's thesis ("the files don't have to
  be code") aimed at a large non-coder audience that already pays for AI
  plugins. JS package is zero-dependency ESM, fine in Electron. Auth: BYO key
  or "Sign in with NanoGPT" (`src/oauth.js`; check whether OAuth redirect
  works in Obsidian, else key-only).
- **Acceptance:** plugin installs from a release zip; approve/reject per
  file; undo via Obsidian's history; submitted to the community list
  (**Mikkel** approves submission).

### G09 · Framework drop-ins: `<describe-change>` and `usePatchling`
`/goal Add a framework-free <describe-change> web component and a React usePatchling hook to 255BITS/patchling (as subpath exports), each turning an app's { path: content } state plus a text box into a streamed diff, approval view, apply and undo.`
- **Repo:** JS · **Size:** M · **Kind:** 🚢
- **Context:** every demo in EX re-implements the same loop (snapshot state,
  run, discard stale results, undo; see EX README "editor demos keep the
  files…" and `relevance/pageSession.js`). Package that once.
- **Acceptance:** `import 'patchling/element'` and
  `import { usePatchling } from 'patchling/react'` (React as optional peer);
  one EX demo migrated to use it; zero new runtime deps for the core entry.

### G10 · Landing analytics and a way to reach us
`/goal Add cookie-free analytics to patchling.app (Cloudflare Web Analytics or equivalent) with events for Run demo, copy npm/pip install, Sign in with NanoGPT and outbound GitHub/npm/PyPI clicks, plus a "building something with this? talk to us" contact path, and document how to read the numbers.`
- **Repo:** JS (`landing/index.html`) · **Size:** S · **Kind:** 🔎 · **Mikkel:** choose analytics tool and contact channel
- **Context:** `landing/` has no analytics, no email capture, no contact
  path; only install commands and the NanoGPT referral link. Site is
  Cloudflare Pages output `landing/` with no build step (`docs/deploy.md`);
  `test/deploy_config.test.js` requires every import to resolve inside
  `landing/`.
- **Acceptance:** events visible in the dashboard after a test visit; no
  cookies; contact form or link lands somewhere Mikkel reads.

### G11 · Integrator target list and interview script
`/goal Produce a list of 30 named teams or products that ship a text box over user-owned state (no-code builders, workflow editors, game/level editors, overlay and design tools, CMS and site builders, notebook tools), each with why patchling fits and a contact route, plus a Mom-Test-style 20-minute interview script about how they handle "describe the change" today.`
- **Repo:** JS (`docs/plans/`) · **Size:** M · **Kind:** 🔎 · **Mikkel:** runs the calls
- **Context:** the landing page pitches "Give your app a describe-the-change
  box". Nobody outside 255BITS has been asked whether they want one. Ask about
  past behavior (what they built, what broke, what they pay for), not about
  patchling.
- **Acceptance:** list in a table; script with no leading questions; a
  one-page log template for each call.
- [Prospect table](integrator-targets.md) · [20-minute interview script](integrator-interview.md) · [Call log template](integrator-call-log.md)

### G12 · Measure the NanoGPT referral revenue that already exists
`/goal Find out what the NanoGPT referral code on patchling.app, the examples and nanoodle has earned to date and per month, and write it into docs/plans/ as the baseline revenue line.`
- **Repo:** JS · **Size:** S · **Kind:** 🔎 · **Mikkel:** NanoGPT dashboard access
- **Context:** links carry `r/FXrrGWE4` (landing, EX README, `relevance/`);
  OAuth carries `invitation_code` (EX commit `9dc4b9a`). This is the only
  revenue path wired today.
- **Acceptance:** number with date; note on whether OAuth sign-ins credit
  the referral.

### G13 · Hosted apply endpoint, fake door first
`/goal Put a "patchling API (hosted smartapply, pay per apply)" section with a waitlist on patchling.app and measure signups for four weeks before building anything; in parallel write a one-page design for api.patchling.app/v1/apply (deterministic free, LLM fallback metered).`
- **Repo:** JS · **Size:** S (page) + S (design) · **Kind:** 🔎 · **Mikkel:** pricing line, go/no-go
- **Context:** teams that cannot ship a key to the browser, or want no LLM
  vendor of their own, are the buyer. A waitlist is the cheapest test.
- **Acceptance:** live section with a counted signup; design doc with cost
  model per apply from G05 numbers.

### G14 · Launch post drafts
`/goal Draft a Show HN post, an r/LocalLLaMA post and a dev.to article for patchling, each leading with one concrete demo (overlay studio or nanoodle) and the G04 benchmark number, and save them under docs/plans/launch/.`
- **Repo:** JS · **Size:** S · **Kind:** 🚢 when posted · **Mikkel:** posts them himself
- **Acceptance:** three drafts, each under the venue's norms, with the
  claims each depends on linked to their source.
- **Depends:** best after G04, can draft now with placeholders.

### G15 · Python notebook demo ("Open in Colab")
`/goal Add a Colab-ready notebook to 255BITS/patchling-examples that installs patchling, transforms a small in-memory project (code plus a JSON config plus Markdown), shows the diff, applies it, and runs the filter on a 200-file sample, linked from both READMEs.`
- **Repo:** EX · **Size:** S · **Kind:** 🚢
- **Context:** every live demo is browser JS; Python users get only CLI docs.
- **Acceptance:** notebook runs top to bottom with a pasted key; badge in
  `patchling-py/README.md` and EX README.

### G16 · Agent-framework tool wrappers
`/goal Ship thin tool wrappers so patchling can be dropped into the OpenAI Agents SDK, the Claude Agent SDK and LangChain as an "edit files from a goal" or "apply this diff" tool, each with a runnable example, and submit to the frameworks' integration lists.`
- **Repo:** PY (`patchling/integrations/`) · **Size:** M · **Kind:** 🚢 · **Mikkel:** approves external submissions
- **Acceptance:** optional extras (`pip install patchling[langchain]`),
  examples pass offline with a mocked LLM.

---

## B. Engine: correctness, cost, parity

### G20 · Land the P1–P5 parity fixes
`/goal Review, rebase if needed and merge patchling-py#40 (five JS/Py differential-corpus divergences, including silent truncation on markdown list deletions), confirming the differential corpus is 112/0/23 in both runtimes.`
- **Repo:** PY · **Size:** S · **Kind:** 🔧 (P2 is silent data loss) · **Mikkel:** merge
- **Context:** #40 is non-draft, mergeable clean, opened 2026-11-20.
- **Acceptance:** merged; new tests in
  `tests/test_differential_corpus_regressions.py` pass on CI.

### G21 · Differential parity in CI, both directions
`/goal Add a CI job to both repos that runs the shared corpus (benchmark/diff-corpus.json plus test/fixtures/parity/*.json) through both the JS and Python appliers and fails on any divergence in output or fallback decision.`
- **Repo:** JS + PY · **Size:** M · **Kind:** 🔧
- **Context:** parity is enforced today by vendored fixtures only
  (`test/fixtures/parity/`, `tests/fixtures/parity/`); the five bugs in #40
  were found by a one-off run. Fast paths differ by design today (G23).
- **Acceptance:** job green on `main`; deliberately broken applier makes it
  red in a test PR.
- **Depends:** G20.

### G22 · Accept SEARCH/REPLACE blocks in smartapply
`/goal Teach parseDiffPerFile/parse_diff_per_file and the deterministic appliers in both repos to accept Aider-style SEARCH/REPLACE edit blocks (and fenced whole-file blocks with a path), so smartapply can apply the edit formats other agents emit, with parity fixtures.`
- **Repo:** JS + PY · **Size:** M · **Kind:** 🚢 (widens who smartapply can serve)
- **Context:** both parsers accept unified diffs and `*** Begin Patch`
  (`src/applydiff.js:34`, `patchling/applydiff.py:325`); no SEARCH/REPLACE.
  Makes G06 and G16 useful to agents that do not emit unified diffs.
- **Acceptance:** fixture set covers exact match, whitespace drift,
  multiple blocks per file, new file; zero clean-wrong on the corpus.

### G23 · Converge the fast paths
`/goal Measure JS applyAdaptedIdentifiers (rename-aware fast path) against Python apply_changes_only (context-agnostic fast path) on the corpus, then port whichever wins (or both, in the same order) so both runtimes take identical deterministic decisions.`
- **Repo:** JS + PY · **Size:** M · **Kind:** 🔧
- **Context:** JS `smartapply` (`src/gptdiff.js` ~381) tries
  `applyPatchToFile ?? applyAdaptedIdentifiers`; Py `smartapply`
  (`patchling/core.py` ~729) tries `apply_patch_to_content` then
  `apply_changes_only`. Same corpus results today, different code.
- **Acceptance:** written comparison; one order in both; parity job (G21)
  covers it.

### G24 · Converge what happens when the model misbehaves
`/goal Make JS and Python smartapply behave the same when the LLM rewrite changes lines the diff did not touch: pick either "replay intent from +/- lines, else throw" (JS today) or "throw" (Py today), implement it in both, and document it.`
- **Repo:** JS + PY · **Size:** S · **Kind:** 🔧
- **Context:** JS calls `applyIntentIgnoringBadContext` before throwing
  `SmartApplyError`; Py raises on `llm_output_respects_diff` failure and also
  has `output_collapsed`, which JS lacks.
- **Acceptance:** same outcome on a shared fixture of misbehaving model
  outputs.

### G25 · Windowed LLM repair (stop rewriting whole files)
`/goal Change the LLM fallback in smartapply (both repos) to send only the failing hunk's neighborhood (e.g. ±60 lines) and splice the returned region back, falling back to whole-file only when the window cannot be located, and report token and latency savings on the fallback cases.`
- **Repo:** JS + PY · **Size:** L · **Kind:** 🔧 (cost; matters for G13)
- **Context:** `APPLY_SYSTEM_PROMPT` (`src/gptdiff.js:57`) and
  `call_llm_for_apply` (`patchling/core.py:962`) ask for "the entire file".
  On a 3,000-line file one fuzzy hunk costs a full rewrite and risks
  collateral edits, which the intent checks then reject.
- **Acceptance:** fallback tokens down by a measured amount on files over
  300 lines; no new clean-wrong; intent check still runs on the spliced file.

### G26 · Generate → apply → verify loop helper
`/goal Add transform(files, goal, { verify, maxRounds }) to both libraries: generate a diff, smartapply it, run a caller-supplied verify function (tests, JSON.parse, lint), feed failures back into the next round, and return files plus a per-round log; replace patchling-py agents/fix-test-agent.py with a call to it.`
- **Repo:** JS + PY · **Size:** M · **Kind:** 🚢
- **Context:** the infographic promises "iterate until done" and the
  automation docs (`docs/examples/automation.md`) show bash loops, but there
  is no API. `agents/fix-test-agent.py` still loads `"gptdiff"` paths and
  hardcodes `o3-mini`.
- **Acceptance:** offline tests with mocked LLM covering success in round 1,
  success in round 3, and give-up at `maxRounds`.

### G27 · Per-file outcomes instead of first-error-wins
`/goal Add smartapplyDetailed / smartapply_detailed returning { files, results: [{ path, status: "clean"|"adapted"|"llm"|"deleted"|"failed", error }] } so callers keep good files when one file fails, keeping the existing smartapply contract unchanged.`
- **Repo:** JS + PY · **Size:** S · **Kind:** 🚢 (every UI wants this)
- **Context:** JS `Promise.all` rejects on the first failure; Py collects
  errors and raises `errors[0]`, discarding the rest. EX demos and nanoodle
  have to treat a 9/10 success as total failure.
- **Acceptance:** typed result in `.d.ts` and Py dataclass; tests for mixed
  outcomes.

### G28 · Cancellation and bounded concurrency
`/goal Add AbortSignal support to generateDiff, smartapply and filterRelevant in JS, a timeout parameter in Python, and a concurrency cap (default 8) on smartapply's per-file fan-out in both.`
- **Repo:** JS + PY · **Size:** S · **Kind:** 🔧
- **Context:** `src/llm.js` has no `signal`; smartapply launches one
  promise/thread per file with no limit (`threading.Thread` per file in
  `core.py`). A 60-file diff fires 60 concurrent LLM calls.
- **Acceptance:** aborting mid-stream rejects with `AbortError` and releases
  the reader; concurrency test with a counting mock.

### G29 · Python library hygiene: quiet, retrying, truncation-aware
`/goal Bring patchling-py's library path to JS parity: replace print() in generate_diff/call_llm_for_diff with logging, add retries with backoff for 429/5xx, detect finish_reason length/content_filter and raise IncompleteCompletionError, and add on_token/on_usage/call_llm hooks.`
- **Repo:** PY · **Size:** M · **Kind:** 🔧
- **Context:** `call_llm_for_diff` prints "Generating diff using model…",
  "Diff generated.", "Diff creation time" on every library call;
  `OpenAI(..., max_retries=0)`; no truncation check, while JS rejects
  incomplete completions (`src/llm.js`, README "IncompleteCompletionError").
  `generate_diff` defaults `max_tokens=32000`, JS defaults to none.
- **Acceptance:** library calls produce no stdout; CLI output unchanged;
  tests for retry and truncation.

### G31 · Python `prepend` takes text, not a path or URL
`/goal Change patchling-py generate_diff(prepend=...) to accept instruction text like JS does, move file/URL loading into the CLI only, and keep a one-release deprecation path for callers passing a path.`
- **Repo:** PY · **Size:** S · **Kind:** 🔧
- **Context:** `generate_diff` treats `prepend` as a file path, or fetches
  it with `urllib` if it starts with http(s). A library silently fetching a
  URL is surprising and a parity break with JS `opts.prepend`.
- **Acceptance:** text works; path works with a `DeprecationWarning`; URL
  fetch only in CLI.

### G32 · Lighter Python install
`/goal Make tiktoken optional in patchling-py (chars/4 fallback, as JS and relevance.py already do), declare requests or drop it for httpx/openai, and add a test that the package imports and runs offline without tiktoken installed.`
- **Repo:** PY · **Size:** S · **Kind:** 🔧 (serverless, air-gapped and fast installs)
- **Context:** `call_llm_for_diff` calls `tiktoken.get_encoding("o200k_base")`,
  which downloads encodings on first use (patchling-py#5 notes a CI
  ProxyError from it). `core.py` imports `requests`, which is not in
  `dependencies`.
- **Acceptance:** `pip install patchling` without tiktoken works;
  `pip install patchling[tokens]` restores exact counts.

### G33 · Python async API
`/goal Add agenerate_diff, asmartapply and afilter_relevant to patchling-py using the async OpenAI client, sharing all parsing and applying code with the sync versions.`
- **Repo:** PY · **Size:** M · **Kind:** 🚢 (FastAPI/Django async backends)
- **Acceptance:** async tests with mocked transport; sync API unchanged.

### G34 · One prompt contract for both runtimes
`/goal Move the diff tool prompt and the apply system prompt into shared parity fixtures (like test/fixtures/parity/relevance.json does for the filter), make JS and Python read identical text, and replace the 'gemini' in model substring hack with a small capability table.`
- **Repo:** JS + PY · **Size:** S · **Kind:** 🔧
- **Context:** `APPLY_SYSTEM_PROMPT` in `src/gptdiff.js:57` and the prompt
  in `patchling/core.py` `call_llm_for_apply` have different rules and
  wording. Py folds the system prompt into the user prompt when `'gemini' in
  model`; JS does not.
- **Acceptance:** fixture test fails if either side drifts.

### G35 · Real-model leaderboard for generateDiff
`/goal Run a fixed suite of 30 transformation tasks (code, JSON, SVG, Markdown) through generateDiff + smartapply on 8–10 NanoGPT models, score applied-and-correct rate, cost and latency, and publish the table in the landing "Any model" section and the READMEs.`
- **Repo:** JS · **Size:** M · **Kind:** 🔎 (and content) · **Mikkel:** spend approval
- **Context:** model guidance in both READMEs is hand-picked prices, not
  measured quality. Defaults have been retired twice (deepseek-reasoner,
  mimo-v2.5-pro-ultraspeed).
- **Acceptance:** script plus dated results; re-runnable to catch model
  retirements.

### G36 · Verify or remove the relevance-filter claims
`/goal Run patchling-py bench/relevance on pallets/flask with hand labels and report real recall, precision and token overhead for xiaomi/mimo-v2.6-flash, then replace every "UNVERIFIED" figure in both READMEs with the measured number or delete it.`
- **Repo:** PY + JS · **Size:** M · **Kind:** 🔎 · **Mikkel:** small spend
- **Context:** both READMEs and env tables say "Flask recall 1.0 / ~0.8x
  overhead: UNVERIFIED". Shipping unverified numbers in the default-model
  row undercuts the benchmark story.
- **Acceptance:** labels file committed; numbers with date and commit.

### G37 · Context-budget warning in buildEnvironment
`/goal Make buildEnvironment / build_environment report the estimated token size of the environment and warn (or throw on opt-in) when it exceeds a configurable budget, pointing callers to filterRelevant.`
- **Repo:** JS + PY · **Size:** S · **Kind:** 🔧
- **Acceptance:** `countTokens` reused; test for warn and throw modes.

---

## C. Hygiene, release, docs

### G30 · Close or land the stale PRs; pick one docs home
`/goal Triage every open PR in patchling (#12, #13, #15) and patchling-py (#2, #5, #23, #25, #28, #29, #37, #40): close the superseded ones with a one-line reason, list the rest with a recommendation, and settle one docs URL so README, pyproject, mkdocs site_url and the landing page agree.`
- **Repo:** JS + PY · **Size:** S · **Kind:** 🔧 · **Mikkel:** docs-domain choice, closes
- **Context:** #15 says "NOT FOR MERGE, close once reviewed". Py #5
  (interleaved `--apply`) looks superseded: `parse_intermixed_args` is in
  `core.py`. Py #2 (diff fences) looks superseded by `extract_diff_blocks`.
  Docs live at three addresses: `255bits.github.io/patchling-py` (README,
  landing), `gptdiff.255labs.xyz` (`mkdocs.yml` `site_url`), and
  `patchling.app/py/` (proposed in #13/#29). Landing also links
  `github.com/255BITS/gptdiff`.
- **Acceptance:** zero stale PRs; one docs URL everywhere; old URLs redirect.

### G38 · Coordinated release of the env-var rename
`/goal Release patchling (npm) 0.3.3 and patchling (PyPI) 0.9.6 together with the PATCHLING_ env-var rename and legacy GPTDIFF_ aliases, with matching changelog wording in both repos.`
- **Repo:** JS + PY · **Size:** S · **Kind:** 🚢 · **Mikkel:** publish
- **Context:** rename merged as patchling#22 and patchling-py#41, both
  under "Unreleased".
- **Depends:** G02.

### G39 · Pin the engine version in live demos
`/goal Replace the unpinned esm.sh/patchling imports in patchling-examples (7 occurrences) and patchling's own index.html and landing (3) with version-pinned URLs, and add a test that fails on an unpinned import.`
- **Repo:** EX + JS · **Size:** S · **Kind:** 🔧
- **Context:** any npm publish instantly changes every live demo, untested.
- **Acceptance:** all imports pinned; test guards it; a short "bump the
  demo pin" step in the release checklist.

---

## D. Examples that show new uses

Each demo is its own entry and can run in parallel. Pattern for all of them:
the EX virtual-FS + sandboxed `<iframe srcdoc>` harness (`overlay.html`,
`object3d.html`), pinned engine (G39), BYO key or NanoGPT sign-in.

### G40 · Shareable creations
`/goal Add a "share" button to the overlay, 3D object and comic demos in patchling-examples that encodes the current file map into a URL (compressed hash, gist fallback for large states) so someone can open exactly what another person made and keep editing it.`
- **Repo:** EX · **Size:** M · **Kind:** 🔎 (shares are a usage signal) 🚢
- **Acceptance:** round-trip test for encode/decode; size limit handled.

### G41 · Demo: résumé / document editor
`/goal Add a patchling-examples demo where a Markdown résumé plus a CSS theme are edited by goals like "tailor this for a staff backend role" and rendered live, with export to PDF via print.`
- **Repo:** EX · **Size:** S · **Kind:** 🚢

### G42 · Demo: game level / config editor
`/goal Add a patchling-examples demo where a small canvas game's level JSON and rules file are changed by goals like "add a moving platform and double the enemies", with the game hot-reloading in an iframe.`
- **Repo:** EX · **Size:** M · **Kind:** 🚢

### G43 · Demo: static site editor
`/goal Add a patchling-examples demo of a three-page static site (HTML, CSS, a data JSON) where goals like "add a pricing page linked from the nav" add files and update links across pages, with a zip export.`
- **Repo:** EX · **Size:** S · **Kind:** 🚢

### G44 · Demo: "apply this agent's broken patch"
`/goal Add a patchling-examples page where a visitor pastes a file and a patch that git apply rejects (with preloaded real examples from G04) and sees applyDiff fail or succeed, then smartapply resolve it, with the cost shown.`
- **Repo:** EX · **Size:** S · **Kind:** 🚢 (the fast-apply wedge, made visible)
- **Depends:** G04 for the preloaded cases (can ship with corpus examples first).

---

## Decisions only Mikkel can make

1. PyPI trusted publisher setup and merging patchling-py#37 (G02), then
   G03/G38 publishes.
2. Merge patchling-py#40 (G20).
3. Analytics tool and contact channel on patchling.app (G10).
4. Whether to test a hosted API (G13) and at what price line.
5. One docs domain (G30).
6. Access to nanoodlecom/nanoodle for G01 (not attached to this channel).
7. Posting launch drafts and approving public listings (G06, G08, G14, G16).
8. Spend on benchmark runs (G05, G35, G36).
