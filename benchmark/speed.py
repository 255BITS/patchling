"""Time apply_anchored in Python, JavaScript and Rust on the same generated patches. Print a Markdown table."""

import time

from differential import BENCHMARK, RUST, runtime
from patchling import apply_anchored


def source(count):
    return [f"    value_{i} = compute(request, {i * 7919})" for i in range(count)]


def text(lines):
    return "".join(line + "\n" for line in lines)


def hunks(path, lines, count):
    """Spread hunks with three context lines on each side over a file."""
    patch = f"--- a/{path}\n+++ b/{path}\n"
    for at in range(len(lines) // count // 2, len(lines), len(lines) // count):
        before, after = lines[at - 3:at], lines[at + 1:at + 4]
        patch += f"@@ -{at - 2},7 +{at - 2},7 @@\n" + text(
            [" " + line for line in before] + ["-" + lines[at], f"+    changed_{at}"] + [" " + line for line in after])
    return patch


def blocks(path, lines, count):
    return path + "\n" + "".join(
        f"<<<<<<< SEARCH\n{text(lines[at:at + 3])}=======\n    changed_{at}\n>>>>>>> REPLACE\n"
        for at in range(0, len(lines), len(lines) // count))


def cases():
    small, medium, large = source(300), source(20_000), source(100_000)
    files = {f"dir{i % 50}/file{i}.py": text(small[:40]) for i in range(5000)}
    yield "3 hunks, 300-line file", 500, {"f.py": text(small)}, hunks("f.py", small, 3)
    yield "1,000 hunks, 100,000-line file", 7, {"f.py": text(large)}, hunks("f.py", large, 1000)
    yield "1 hunk, project of 5,000 files", 50, files, hunks("dir7/file7.py", small[:40], 1)
    yield "1,000 SEARCH blocks, 20,000-line file", 7, {"f.py": text(medium)}, blocks("f.py", medium, 1000)


def fastest(runs, diff, original):
    best = float("inf")
    for _ in range(runs):
        start = time.perf_counter()
        apply_anchored(diff, original)
        best = min(best, time.perf_counter() - start)
    return best * 1000


def main():
    names, examples = [], []
    for name, runs, original, diff in cases():
        names.append(name)
        examples.append({"runs": runs, "original": original, "diff": diff})
    columns = [
        [fastest(**example) for example in examples],
        runtime(["node", str(BENCHMARK / "differential.mjs")], examples),
        runtime(RUST, examples),
    ]
    print("| Patch | Python ms | JavaScript ms | Rust ms |\n| --- | ---: | ---: | ---: |")
    for name, *times in zip(names, *columns, strict=True):
        print(f"| {name} |", " | ".join(f"{ms:.3g}" for ms in times), "|")


if __name__ == "__main__":
    main()
