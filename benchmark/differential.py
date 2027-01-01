"""Compare the checked-out Python package with the JS and Rust implementations beside this file.

smartapply and apply_partial run on every case too, in JavaScript and Python. Model requests of
smartapply are intercepted.
"""

import argparse
from dataclasses import asdict
import difflib
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

from patchling import PatchError, SmartApplyError, apply_anchored, apply_partial, plan_anchored, smartapply_detailed

import patch_cases

BENCHMARK = Path(__file__).resolve().parent
FIXTURES = BENCHMARK.parent / "test" / "fixtures" / "parity"
RUST = ["cargo", "run", "--quiet", "--release", "--locked", "--example", "conformance",
        "--manifest-path", str(BENCHMARK.parent / "rust" / "Cargo.toml")]
# Every runtime reports these fields of a hunk. Only JS and Python add digests.
HUNK_FIELDS = ("path", "section", "hunk", "ranges", "counts", "candidates", "status", "method",
               "reason", "source", "staged", "source_line", "column")


def cases():
    examples = json.loads((BENCHMARK / "diff-corpus.json").read_bytes())["examples"]
    if not examples:
        raise ValueError("Empty benchmark corpus")
    for example in examples:
        yield {"name": example["name"], "original": example["original"], "diff": example["diff"],
               "refused": example.get("refused", False) or example.get("unreadable", False)}

    # Compare against an independent expected map, not just the other runtime.
    # Rust reads these same inputs in rust/tests/conformance.rs.
    portable = json.loads((FIXTURES.parent / "portable-patches.json").read_bytes())["cases"]
    if not portable:
        raise ValueError("Empty portable fixture")
    for row in portable:
        yield {"name": "portable/" + row["id"], "portable": True, **row}

    partial = json.loads((FIXTURES.parent / "partial-patches.json").read_bytes())["cases"]
    if not partial:
        raise ValueError("Empty fixture for apply_partial")
    for row in partial:
        yield {"name": "partial/" + row["id"], "smart": False, **row}

    for fixture in sorted(FIXTURES.glob("*.json")):
        data = fixture.read_bytes()
        payload = json.loads(data)
        rows = payload.get("cases")
        if rows == []:
            raise ValueError(f"No cases in {fixture.name}")
        if rows is None or not any("original" in row or "diff" in row for row in rows):
            # Prompt and relevance contracts are input documents. Exercise
            # their actual UTF-8 contents as patches as well as running their
            # native contract tests in both languages.
            lines = data.decode("utf-8").splitlines(keepends=True)
            diff = "".join(difflib.unified_diff([], lines, "/dev/null", "b/" + fixture.name))
            if lines and not lines[-1].endswith("\n"):
                diff += "\n\\ No newline at end of file\n"
            yield {"name": fixture.name, "original": {}, "diff": diff}
            continue

        # Apply fixtures use the benchmark's file map or the single f.txt
        # shorthand used by smartapply-fast-paths.json.
        for row in rows:
            original = row["original"]
            if isinstance(original, str):
                original = {"f.txt": original}
            yield {
                "name": f"{fixture.name}/{row['id']}",
                "original": original,
                "diff": row["diff"],
                "refused": row.get("refused", "code" in row),
            }


def contract():
    """The contract rows of all three runtimes, with their independent expectations."""
    rows = json.loads((FIXTURES.parent / "executor-contract.json").read_bytes())["cases"]
    if not rows:
        raise ValueError("Empty contract fixture")
    for row in rows:
        yield {"name": "contract/" + row["id"], **row}


def smart(example):
    fallback = []
    stop = "differential test reached the model"

    def stop_at_model(path, *args, **kwargs):
        fallback.append(path)
        raise RuntimeError(stop)

    with patch("patchling.core.call_llm_for_apply_with_think_tool_available", stop_at_model):
        try:
            result = smartapply_detailed(example["diff"], example["original"])
        except SmartApplyError:
            if example.get("refused"):
                return {"refused": True, "fallback": sorted(fallback)}
            raise

    outcomes = {}
    for record in result.results:
        if record.status == "failed" and record.error != stop and not example.get("refused"):
            raise ValueError(f"{example['name']}: {record.path}: {record.error}")
        outcomes[record.path] = record.status
    return {"files": result.files, "outcomes": outcomes, "fallback": sorted(fallback)}


def outcome(example, **options):
    """Keep the stable part of whatever a generated case does."""
    fallback = []

    def stop_at_model(path, *args, **kwargs):
        fallback.append(path)
        raise RuntimeError("differential test reached the model")

    with patch("patchling.core.call_llm_for_apply_with_think_tool_available", stop_at_model):
        try:
            result = smartapply_detailed(example["diff"], example["original"], **options)
        except SmartApplyError as exc:
            return {"code": exc.code, "path": exc.path}
    return {"files": result.files, "outcomes": {r.path: r.code or r.status for r in result.results},
            "fallback": sorted(fallback)}


def anchored(call):
    try:
        return call()
    except PatchError as exc:
        return {"code": exc.code, "path": exc.path}


def partial(example):
    result = apply_partial(example["diff"], example["original"], accept=example.get("accept"))
    # JSON has no tuples.
    hunks = json.loads(json.dumps([asdict(hunk) for hunk in result.hunks]))
    return {"files": result.files, "hunks": hunks, "refusedPatch": result.refused_patch}


def evaluate(example):
    diff, original = example["diff"], example["original"]

    def planned():
        plan = plan_anchored(diff, original)
        return {"files": plan.files, "staged": plan.staged, "pending": plan.pending, "hunks": plan.hunks}

    result = {"smart": smart(example)} if example.get("smart") else {}
    if example.get("generated"):
        result = {"smart": outcome(example), "careful": outcome(example, anchored_context=True),
                  "local": outcome(example, local_only=True)}
    return {**result, "applied": anchored(lambda: {"files": apply_anchored(diff, original)}),
            "planned": anchored(planned), "partial": partial(example)}


def comparable(outcome):
    """Keep what every runtime reports. Rust names no path for an invalid patch."""
    if outcome.get("code") == "invalid_patch":
        return {"code": "invalid_patch"}
    if "hunks" in outcome:
        return {**outcome, "hunks": [{k: hunk.get(k) for k in HUNK_FIELDS} for hunk in outcome["hunks"]]}
    return outcome


def runtime(command, examples):
    child = subprocess.run(command, input=json.dumps(examples), text=True, stdout=subprocess.PIPE, check=True)
    results = json.loads(child.stdout)
    if len(results) != len(examples):
        raise ValueError(f"{command[0]} returned {len(results)} results for {len(examples)} cases")
    return results


def unexpected(example, result):
    """Check an independent expectation, so the same error in every runtime still fails."""
    if "anchored" in example:
        return result["applied"] != example["anchored"]
    if not (example.get("portable") or example.get("refused")):
        return False
    outcome = result["smart"]
    refused = outcome.get("refused") or "failed" in outcome.get("outcomes", {}).values()
    expected = example.get("expected", example["original"])
    return (refused != example.get("refused", False) or bool(outcome["fallback"])
            or outcome.get("files", example["original"]) != expected)


def formatted(result):
    return json.dumps(result, indent=2, sort_keys=True, ensure_ascii=True).splitlines()


def report(name, results):
    """Print where the runtimes differ and return whether they do."""
    (first, expected), *others = results.items()
    different = False
    for other, actual in others:
        if actual != expected:
            different = True
            print(f"Mismatch in {name}")
            print(*difflib.unified_diff(formatted(expected), formatted(actual), first, other, lineterm=""), sep="\n")
    return different


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cases", type=int, default=3000, help="number of generated patches (default 3000)")
    parser.add_argument("--seed", type=int, default=0, help="seed of the generated patches (default 0)")
    args = parser.parse_args()

    examples = [{"smart": True, **example} for example in cases()] + list(contract())
    fixed = len(examples)
    for i, example in enumerate(patch_cases.generate(args.cases, args.seed)):
        examples.append({"name": f"generated/{args.seed}/{i}", "generated": True, **example})

    js = runtime(["node", str(BENCHMARK / "differential.mjs")], examples)
    rust = runtime(RUST, examples)
    failures = file_patches = fallbacks = accepted = 0
    hunks = {"applied": 0, "already_there": 0, "refused": 0}
    for example, js_result, rust_result in zip(examples, js, rust, strict=True):
        py_result = evaluate(example)
        failed = unexpected(example, py_result)
        if failed:
            print(f"Unexpected outcome in {example['name']!r}: {py_result!r}")
        for kind, label in (("smart", "smartapply"), ("careful", "anchored smartapply"), ("local", "local smartapply")):
            if kind not in js_result:
                continue
            js_smart = js_result[kind]
            js_smart.get("fallback", []).sort()  # Ignore completion order of concurrent file jobs.
            if kind == "local" and js_smart.get("fallback"):
                failed = True
                print(f"A model request in spite of localOnly for {example['name']!r}")
            file_patches += len(js_smart.get("outcomes", {}))
            fallbacks += len(js_smart.get("fallback", []))
            failed |= report(f"{label} of {example['name']!r}", {"JS": js_smart, "Python": py_result[kind]})
        failed |= report(f"partial result of {example['name']!r}",
                         {"JS": js_result["partial"], "Python": py_result["partial"]})
        for hunk in js_result["partial"]["hunks"]:
            hunks[hunk["status"]] += 1
        accepted += "files" in js_result["applied"]
        for kind in ("applied", "planned"):
            outcomes = {"JS": js_result[kind], "Python": py_result[kind], "Rust": rust_result[kind]}
            failed |= report(f"{kind} files of {example['name']!r}",
                             {name: comparable(outcome) for name, outcome in outcomes.items()})
            paths = {name: outcomes[name].get("path") for name in ("JS", "Python")}
            failed |= report(f"{kind} path of {example['name']!r}", paths)
        if failed:
            failures += 1
            if example.get("generated"):
                print("Input:", json.dumps({"original": example["original"], "diff": example["diff"]}))
    print(f"{fixed} fixed and {len(examples) - fixed} generated cases, {accepted} applied anchored, "
          f"{file_patches} smart file patches, {fallbacks} JS smartapply fallbacks, "
          f"{hunks['applied']} of {sum(hunks.values())} hunks applied one by one, {failures} divergent cases")
    return int(failures > 0)


if __name__ == "__main__":
    sys.exit(main())
