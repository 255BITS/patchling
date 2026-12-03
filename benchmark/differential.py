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
RELEVANCE_FIXTURES = {"binary.json", "parser.json", "relevance.json", "truncation.json"}


def cases():
    examples = json.loads((BENCHMARK / "diff-corpus.json").read_bytes())["examples"]
    if not examples:
        raise ValueError("Empty benchmark corpus")
    for example in examples:
        yield {"name": example["name"], "original": example["original"], "diff": example["diff"]}

    for fixture in sorted(FIXTURES.glob("*.json")):
        data = fixture.read_bytes()
        payload = json.loads(data)
        if fixture.name in RELEVANCE_FIXTURES:
            # These are relevance vectors, not patch records. Exercise each
            # real document as a UTF-8 file creation; CI also runs its native
            # filter assertions in both languages.
            lines = data.decode("utf-8").splitlines(keepends=True)
            diff = "".join(difflib.unified_diff([], lines, "/dev/null", "b/" + fixture.name))
            if lines and not lines[-1].endswith("\n"):
                diff += "\n\\ No newline at end of file\n"
            yield {"name": fixture.name, "original": {}, "diff": diff}
            continue

        # Apply fixtures use the benchmark's file map or the single f.txt
        # shorthand used by smartapply-fast-paths.json.
        rows = payload["cases"]
        if not rows:
            raise ValueError(f"No patch cases in {fixture.name}")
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
