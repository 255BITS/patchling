"""Compare the checked-out Python package with the JS implementation beside this file."""

import difflib
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

from patchling import SmartApplyError, smartapply_detailed


BENCHMARK = Path(__file__).resolve().parent
FIXTURES = BENCHMARK.parent / "test" / "fixtures" / "parity"


def cases():
    examples = json.loads((BENCHMARK / "diff-corpus.json").read_bytes())["examples"]
    if not examples:
        raise ValueError("Empty benchmark corpus")
    for example in examples:
        yield {"name": example["name"], "original": example["original"], "diff": example["diff"],
               "refused": example.get("refused", False)}

    # Compare against an independent expected map, not just the other runtime.
    # Rust reads these same inputs in rust/tests/conformance.rs.
    portable = json.loads((FIXTURES.parent / "portable-patches.json").read_bytes())["cases"]
    if not portable:
        raise ValueError("Empty portable fixture")
    for row in portable:
        yield {"name": "portable/" + row["id"], "portable": True, **row}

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
                "refused": row.get("refused", False),
            }


def run(example):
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


def formatted(result):
    return json.dumps(result, indent=2, sort_keys=True, ensure_ascii=True).splitlines()


def main():
    examples = list(cases())
    child = subprocess.run(
        ["node", BENCHMARK / "differential.mjs"], input=json.dumps(examples),
        text=True, stdout=subprocess.PIPE, check=True,
    )
    results = json.loads(child.stdout)
    if len(results) != len(examples):
        raise ValueError(f"JS returned {len(results)} results for {len(examples)} cases")

    failures = file_patches = fallbacks = 0
    for example, js in zip(examples, results):
        py = run(example)
        js["fallback"].sort()  # Ignore completion order of concurrent file jobs.
        file_patches += len(js.get("outcomes", {}))
        fallbacks += len(js["fallback"])
        if example.get("portable") or example.get("refused"):
            refused = py.get("refused") or "failed" in py.get("outcomes", {}).values()
            expected = example.get("expected", example["original"])
            if (refused != example.get("refused", False) or py["fallback"]
                    or py.get("files", example["original"]) != expected):
                failures += 1
                print(f"Unexpected outcome in {example['name']!r}: {py!r}")
        if js != py:
            failures += 1
            print(f"Mismatch in {example['name']!r}")
            for line in difflib.unified_diff(formatted(js), formatted(py), "JS", "Python", lineterm=""):
                print(line)
    print(f"{len(examples)} cases, {file_patches} file patches, "
          f"{fallbacks} JS smartapply fallbacks, {failures} divergent cases")
    return int(failures > 0)


if __name__ == "__main__":
    sys.exit(main())
