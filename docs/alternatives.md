# Patchling and the alternatives

These are the checks behind the [comparison in the README](../README.md#how-it-compares).
They ran offline on January 1, 2027, with the source of Patchling on that day. Other tools change, so
check the linked pages before you decide.

## One edit, two places

This file has the same two lines in `a` and `b`:

```python
def a():
    x = 1
    return x

def b():
    x = 1
    return x
```

The edit changes `return x` to `return x + 1`, with `x = 1` as its only context. It fits both
functions. The result depends on the line above the hunk.

| Tool | `@@` | `@@ def b():` | `@@ -6,2 +6,2 @@` |
| --- | --- | --- | --- |
| Patchling `applyAnchored` | Refuses | Edits `b` | Refuses |
| Patchling `smartapply`, empty key | Refuses | Edits `b` | Edits `b`, the copy at that line |
| OpenAI Agents SDK, [Python](https://github.com/openai/openai-agents-python/blob/d82f5cd98e57201d9fe740558a336faaf12b7a0e/src/agents/apply_diff.py) and [JavaScript](https://github.com/openai/openai-agents-js/blob/e44e9f8c525b3e3652922635135045ae89169284/packages/agents-core/src/utils/applyDiff.ts) | **Edits `a`** | Edits `b` | Not part of its format |
| [mpatch](https://github.com/romelium/mpatch) 1.8.1, Python bindings | Refuses | Refuses | Edits `b`, the copy at that line |

- Patchling reads the label `@@ def b():` inside a `*** Begin Patch` envelope. This came after
  JavaScript 0.3.6 and Python 0.9.9. In those versions `applyAnchored` refuses the label, and
  `smartapply` edits `a` for the first two columns.
- With a stale number such as `@@ -40,2 +40,2 @@`, `smartapply` and mpatch edit `b`, the nearest
  copy. `applyAnchored` refuses.
- The OpenAI helper also edited the first place when the header itself, such as
  `@@ def run(self):`, occurs twice. It does raise an error in one such case: a later hunk reuses a
  header from higher up, and two places fit equally well.

## Patchling on the recorded patches

The [corpus](../benchmark/rescued/README.md) has 200 patches that models wrote. Most come from small
models, and every patch was picked because Git refused it or had to move it. Patches with an unclear
target were left out. Patchling was tuned on this set, so it says little about other files.

| Offline function | Exact | Wrong | Refused |
| --- | ---: | ---: | ---: |
| `smartapply` with an empty key | 163 | 0 | 37 |
| `applyAnchored` | 83 | 0 | 117 |

JavaScript and Python gave the same counts. In JavaScript 0.3.6 and Python 0.9.9, `smartapply` has the
same result and `applyAnchored` applies 67. `test/recorded-patches.test.js` repeats the count.
Exact means that every character of every file matches. It does not mean that the code works.

## Git with other options

`git apply` refuses 162 of these patches, as expected from how they were picked. Its options recover
many of them. We scored Git 2.53.0 in the same way.

| Options | Exact | Wrong | Refused |
| --- | ---: | ---: | ---: |
| None | 31 | 7 | 162 |
| `--recount` | 69 | 3 | 128 |
| `--recount -C1 --ignore-whitespace` | 110 | 3 | 87 |

[`--recount`](https://git-scm.com/docs/git-apply) ignores the row counts in the patch. `-C1` needs
only one matching context line on each side.

## Whole-file rewriting

On the same 200 patches, GLM-5.3 rewrote 103 files exactly and 96 wrongly in December 2026. It did
better than `smartapply` on the 43 patches from archived runs, with 27 exact against 15. Newer or larger
models may do better. [Full comparison](fast-apply-comparison.md)

## Hosted fast-apply models

[Morph](https://docs.morphllm.com/models/apply) and
[Relace](https://docs.relace.ai/docs/instant-apply/quickstart) merge a shortened snippet into the
original file. The snippet marks unchanged code with a comment such as `// ... existing code ...`.
Morph states 98% accuracy. We have not measured either service, and Patchling does not read such
snippets.
