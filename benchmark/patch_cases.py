"""Seeded proposals for differential.py: edits in every supported format, then damage,
and edits of code that has changed since.

The same seed always gives the same case. A case is a file map and a patch. It has
no expected result, since only agreement between the runtimes is under test.
"""

import difflib
import json
from pathlib import Path
import random
import re


FIXTURES = Path(__file__).resolve().parent.parent / "test" / "fixtures"
NO_NEWLINE = "\\ No newline at end of file"
PATHS = ["f", "src/a.js", "a/b", "b/f", "my file.txt", "é.py", "lib/x b/y.md", "Makefile", "constructor", "__proto__",
         "app/[id]/$x.tsx", "(a)/~b.c#d", "my dir/{b}.js"]
CODE = ["start()", "wait()", "check()", "}", "", "    return x", "if (a) {", "x = 1", "x = 2", "end", "class A:", "class B:"]
COMMENTS = ["// Keep this note.", "// two words", "  // Indented note!", "// go build", "// Word", "// a - b", "/* c */"]
# Text that looks like patch syntax, or that languages split and trim differently.
AWKWARD = ["-- x", "--- a/f", "+++ b/f", "++i", "+ +", "-", "+", "@@", "@@ -1 +1 @@", "=======", "```", "```diff", "\\", "*** x",
           NO_NEWLINE, "index 12..34", "diff --git a/f b/f", "s = 'it", "a\\", "a\u2028b", "\u0085", "\u00a0", "\ufeff", "\f", "🙂",
           "tail  ", "\t", "2.53.0", "-- ", "a/x b/x"]
# Lines above a code fence: paths that count, near misses and prose.
LABELS = ["src/b.js", "app/[id]/page.tsx", "$lib/a.ts", "~/a.sh", "a=b.js", "src=b.js", "#a.js", "[id]/run", "{b}.js", "my dir/a.js",
          "my notes.txt", "### src/a.js", "**src/a.js**", "**`src/a.js`**", "- a/b.js", "`src/a.js`:", "Change src/a.js:", "See src/a.js.",
          "Usage", "</summary>", "https://example.com/a.js", "src/a.js ", "1.5", "a.1b", "a.b\u00e9", ""]
INFOS = ["", "", "", "js", "diff", "js src/b.js", "js app/[id]/page.tsx", 'js title="src/a.js"', "js title=src/a.js", "js {1,3}", "a.b", "text my dir/a.js"]
# Names and rows of the code in stale cases. The matcher reads names, lengths and repeated rows.
NAMES = ["user", "uid", "total", "count", "item", "items", "config", "cfg", "data", "self.cache", "ctx.user", "$row", "id", "a", "b2",
         "maxRetries", "MAX_RETRIES", "größe", "x" * 1030]
ROWS = ["  const {0} = load({1});", "  if ({0} > {1}) return {0};", "  {0}.push({1});", "  send({0}, '{1}');", "  {0} += 1;", "  {0} = {1}",
        "  return {0};", "  // Use {0} here.", "  log(\"{0}\", {1}, {2});", "  }}", "", "  done();", "  {0}({1}, {1}) // {2}"]
ENDINGS = ["\n"] * 7 + ["\r\n"] * 2 + ["\r"]


def source_lines(r):
    pool = CODE + r.choice([[], [], COMMENTS, AWKWARD])
    count = r.choice([0, 1, 2, 3, 5, 8, 14, 20])
    # Mostly unique lines, so that clean edits usually have one site.
    return [f"line {i}" if r.random() < .5 else r.choice(pool) for i in range(count)]


def edited(r, lines, pool=CODE):
    lines = list(lines)
    for _ in range(r.choice([1, 1, 1, 2, 3])):
        i = r.randint(0, len(lines))
        kind = r.random()
        if kind < .4 or i == len(lines):
            lines[i:i] = r.choices(pool, k=r.randint(1, 2))
        elif kind < .65:
            del lines[i:i + r.randint(1, 3)]
        else:
            lines[i] += "z"
    return lines


def joined(r, lines, ending, terminated=True):
    ends = [r.choice(["\n", "\r\n", "\r"]) if ending is None else ending for _ in lines]
    if lines and not terminated:
        ends[-1] = ""
    return "".join(line + end for line, end in zip(lines, ends))


def hunks(r, old, new, terminated):
    """Unified hunks as lists of rows, with the usual header first."""
    result = []
    matcher = difflib.SequenceMatcher(None, old, new, autojunk=False)
    for group in matcher.get_grouped_opcodes(r.choice([0, 1, 3, 3])):
        rows = []
        # Without context on one side, only the file shows that an insertion is already there.
        if len(group) > 1 and r.random() < .15:
            dropped = r.choice([0, len(group) - 1])
            group = [part for i, part in enumerate(group) if i != dropped or part[0] != "equal"]
        for tag, a, b, c, d in group:
            sides = [(" ", a, b, old)] if tag == "equal" else [("-", a, b, old), ("+", c, d, new)]
            for prefix, start, end, lines in sides:
                for i in range(start, end):
                    rows.append(prefix + lines[i])
                    if not terminated and i == len(lines) - 1:
                        rows.append(NO_NEWLINE)
        a, b, c, d = group[0][1], group[-1][2], group[0][3], group[-1][4]
        result.append([f"@@ -{a + (b > a)},{b - a} +{c + (d > c)},{d - c} @@", *rows])
    return result


def unified(r, path, old, new, terminated):
    """`old` or `new` is None for a creation or deletion."""
    body = [row for hunk in hunks(r, old or [], new or [], terminated) for row in hunk]
    pair = ["--- a/" + path if old is not None else "--- /dev/null",
            "+++ b/" + path if new is not None else "+++ /dev/null"]
    if r.random() < .06:
        prefix = r.choice([("i/", "w/"), ("", ""), ("a/", "a/"), ("b/", "a/"), ("a/", "")])
        pair = [marker + side + path for marker, side in zip(("--- ", "+++ "), prefix)]
    if r.random() < .5:
        return pair + body
    git = [f"diff --git a/{path} b/{path}"]
    if old is None or new is None:
        git.append(("new" if old is None else "deleted") + " file mode 100644")
    if r.random() < .6:
        git.append("index 12ab..34cd" + r.choice(["", "", "", " 100644"]) + r.choice(["\r", "\r\r"]) * (r.random() < .05))
    if r.random() < .06:
        git.append(r.choice(["old mode 100644", "similarity index 90%", "Change x to y.", "new mode ", "index", ""]))
    return git + pair * bool(body or r.random() < .2) + body


def envelope(r, path, old, new, terminated):
    if old is None:
        return ["*** Add File: " + path, *("+" + line for line in new)]
    if new is None:
        return ["*** Delete File: " + path]
    rows = ["*** Update File: " + path]
    for header, *body in hunks(r, old, new, True):
        rows += [r.choice(["@@", "@@", "@@ " + r.choice(CODE), header]), *body]
    return rows + ["*** End of File"] * (r.random() < .15)


def blocks(r, path, old, new, terminated):
    """SEARCH blocks, or a labelled whole file."""
    path = f"`{path}`" if r.random() < .3 else path
    fence = r.choice(["```", "```js", "~~~", "```diff"])
    if new is None or r.random() < .2:
        return [path, fence, *(new or []), fence[:3]]
    i = r.randint(0, len(old or []))
    search = (old or [])[i:i + r.randint(1, 3)]
    if r.random() < .2:
        search = ["  " + line for line in search]
    rows = ["<<<<<<< SEARCH", *search, "=======", *edited(r, search), ">>>>>>> REPLACE"]
    return r.choice([[path, *rows], [path, *rows], rows, [path, fence, *rows, fence[:3]], [fence, path, *rows, fence[:3]]])


def example(r):
    """A code fence beside the edits. The line above it may or may not name a file."""
    label = r.choice(LABELS)
    fence = r.choice(["```", "```", "~~~"])
    rows = [label, *[""] * r.choice([0, 0, 0, 1]), fence + r.choice(INFOS), *r.choices(CODE, k=2), fence]
    return rows if r.random() < .9 else rows[:-1]


def drifted(r, old, new):
    """The current file, which may differ from the one the author saw."""
    kind = r.random()
    current = list(old)
    if kind < .15:
        current = list(new or old)
    elif kind < .3:
        current += old[:r.randint(0, len(old))]
    for _ in range(r.choice([0, 0, 1, 2])):
        current.insert(r.randint(0, len(current)), r.choice(COMMENTS))
    return current


def damaged(r, rows):
    """One mistake which models, mail clients, editors or truncation introduce."""
    rows = list(rows)
    i = r.randrange(len(rows)) if rows else 0
    row = rows[i] if rows else ""
    kind = r.randrange(12)
    if kind == 0:
        del rows[i:i + 1]
    elif kind == 1:
        rows.insert(i, r.choice(rows + AWKWARD))
    elif kind == 2:
        rows.insert(i, "")
    elif kind == 3:
        rows[i:i + 1] = [row[1:]]
    elif kind == 4:
        rows[i:i + 1] = [row.rstrip()]
    elif kind == 5:
        rows[i:i + 1] = [row + r.choice([" ", "\t", "\r", "x", "\f", "\u2028"])]
    elif kind == 6:
        rows[i:i + 1] = [r.choice(" +-\\@") + row]
    elif kind == 7:
        rows[i:] = rows[i:i + r.randint(1, 4)]
    elif kind == 8:
        j = r.randrange(len(rows)) if rows else 0
        rows[i:i + 1], rows[j:j + 1] = rows[j:j + 1], rows[i:i + 1]
    elif kind == 9 and rows:
        # Miscount a hunk, or move or remove its line numbers.
        header = r.choice([i for i, row in enumerate(rows) if row.startswith("@@")] or [i])
        digits = [j for j, c in enumerate(rows[header]) if c.isdigit()]
        if digits:
            j = r.choice(digits)
            rows[header] = r.choice([rows[header][:j] + r.choice("0123579") + rows[header][j + 1:], "@@", "@@ @@"])
    elif kind == 10 and rows:
        j = r.randint(0, len(row))
        rows[i] = row[:j] + r.choice([" ", "\t", "\"", "/", "\\", "0", "é", ""]) + row[j + 1:]
    else:
        rows += r.choice([["-- ", "2.53.0", ""], ["Notes:", "- done"], [""], ["That is all."], ["```"]])
    return rows


def mutated_fixture(r, seeds):
    row = r.choice(seeds)
    lines = row["diff"].split("\n")
    for _ in range(r.choice([1, 1, 2, 3])):
        lines = damaged(r, lines)
    files = dict(row["original"])
    if files and r.random() < .2:
        path = r.choice(sorted(files))
        files[path] = r.choice(["", files[path].rstrip("\r\n"), files[path] * 2, files[path].replace("\n", "\r\n")])
    return {"original": files, "diff": "\n".join(lines)}


def function(r, names):
    rows = [r.choice(ROWS).format(*r.choices(names, k=3)) for _ in range(r.randint(2, 7))]
    return [f"function {r.choice(names)}({r.choice(names)}) {{", *rows, "}", ""]


def renamed(r, lines, names):
    """Rename one or two names, everywhere or from some row on."""
    for old in r.sample(names, r.choice([1, 1, 2])):
        new = r.choice([old + "2", "new" + old, r.choice(NAMES)])
        word = re.compile(rf"(?<![\w$]){re.escape(old)}(?![\w$])")
        start = r.choice([0, 0, 0, r.randint(0, len(lines))])
        lines = [word.sub(lambda _: new, line) if i >= start else line for i, line in enumerate(lines)]
    return lines


def stale_case(r):
    """A patch for code that has changed since: new names, other context, copies and wrong line numbers."""
    names = r.sample(NAMES, 5)
    old = [row for _ in range(r.randint(1, 4)) for row in function(r, names)]
    new = list(old)
    for _ in range(r.choice([1, 1, 1, 2])):
        i = r.randrange(len(new))
        rows = [r.choice(ROWS).format(*r.choices(names, k=3)) for _ in range(r.randint(1, 2))]
        new[i:i + r.choice([0, 1, 1, 2])] = rows if r.random() < .85 else []
    current = list(new if r.random() < .1 else old)
    if r.random() < .5:
        current = renamed(r, current, names)
    if r.random() < .3:
        # A copy, which may differ in its names.
        i = r.randrange(len(current) + 1)
        copy = current[i:i + r.randint(2, 9)]
        current[i:i] = renamed(r, copy, names) if r.random() < .3 else copy
    for _ in range(r.choice([0, 0, 1, 1, 2, 3])):
        i = r.randrange(len(current) + 1)
        row = r.choice(ROWS).format(*r.choices(names, k=3))
        current[i:i + r.choice([0, 1])] = [row] if r.random() < .8 else []
    terminated = r.random() < .95
    sections = hunks(r, old, new, terminated)
    if r.random() < .25:
        shift = r.choice([-3, -1, 1, 4, 40])
        sections = [[re.sub(r"\d+(?=,)", lambda n: str(max(1, int(n[0]) + shift)), head), *rows] for head, *rows in sections]
    rows = [row for section in sections for row in section]
    if r.random() < .1:
        rows = damaged(r, rows)
    path = r.choice(PATHS)
    rows = [f"--- a/{path}", f"+++ b/{path}", *rows]
    return {"original": {path: joined(r, current, r.choice([*ENDINGS, None]), terminated)},
            "diff": joined(r, rows, r.choice([*ENDINGS, *ENDINGS, None]))}


def load_seeds():
    return json.loads((FIXTURES / "executor-contract.json").read_bytes())["cases"]


def case(seed, seeds):
    r = random.Random(seed)
    if r.random() < .3:
        return mutated_fixture(r, seeds)
    if r.random() < .4:
        return stale_case(r)
    files = {}
    render = r.choice([unified, unified, unified, envelope, blocks])
    sections = []
    for path in r.sample(PATHS, r.choice([1, 1, 2, 3])):
        old = source_lines(r)
        new = edited(r, old, CODE + r.choice([[], [], AWKWARD]))
        terminated = r.random() < .85
        operation = r.random()
        if operation > .1:
            files[path] = joined(r, drifted(r, old, new), r.choice([*ENDINGS, None]), terminated)
            if r.random() < .05:
                files[path] = "\ufeff" + files[path]
        for before, after in [(old, new), (new, edited(r, new))][:r.choice([1, 1, 1, 2])]:
            before = None if operation < .15 else before
            after = None if .15 < operation < .25 else after
            section = render(r, path, before, after, terminated)
            if r.random() < .25:
                section = damaged(r, section)
            sections.append(section)
    if r.random() < .1:
        r.shuffle(sections)
    rows = [row for section in sections for row in section + [""] * (r.random() < .15)]
    if render is envelope:
        rows = ["*** Begin Patch", *rows, "*** End Patch"]
    if r.random() < .1:
        fence = r.choice(["```diff", "```diff", "```", "```patch", "~~~", "```python"])
        rows = r.choice([[], ["Here is the change:", ""], [r.choice(LABELS)]]) + [fence, *rows, fence[:3]]
    if r.random() < .12:
        rows = r.choice([example(r) + rows, rows + example(r), rows + [""] + example(r)])
    if r.random() < .3:
        rows = damaged(r, rows)
    diff = joined(r, rows, r.choice([*ENDINGS, *ENDINGS, None]), r.random() < .85)
    return {"original": files, "diff": diff}


def generate(count, seed=0):
    seeds = load_seeds()
    return [case(f"{seed}/{i}", seeds) for i in range(count)]
