use patchling::{apply_diff, Files, PatchError};

fn edit(before: &str, hunk: &str) -> Result<String, PatchError> {
    let files = Files::from([("f".into(), before.into())]);
    let patch = format!("--- a/f\n+++ b/f\n{hunk}");
    Ok(apply_diff(&patch, &files)?.remove("f").unwrap())
}

#[test]
fn apply_multiple_sections_without_mutating_the_input() {
    let files = Files::from([
        ("f".to_owned(), "start\n".to_owned()),
        ("g".into(), "one\n".into()),
    ]);
    let patch = "--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-start\n\
                 --- a/g\n+++ b/g\n@@ -1 +1 @@\n-one\n+two\n\
                 --- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+new\n\
                 --- a/f\n+++ b/f\n@@ -1 +1 @@\n-new\n+changed\n";
    let result = apply_diff(patch, &files).unwrap();
    assert_eq!(result["f"], "changed\n");
    assert_eq!(result["g"], "two\n");
    let broken = format!("{patch}--- a/g\n+++ b/g\n@@ -1 +1 @@\n-wrong\n+bad\n");
    assert_eq!(
        apply_diff(&broken, &files),
        Err(PatchError::NoMatch("g".into()))
    );
    assert_eq!(files["f"], "start\n");
    assert_eq!(files["g"], "one\n");
}

#[test]
fn checked_deletions_and_replayable_creations() {
    let files = Files::from([
        ("f".to_owned(), "a\nb\n".to_owned()),
        ("empty".into(), "".into()),
    ]);
    for hunk in ["@@ -1 +0,0 @@\n-a\n", "@@ -1,2 +0,0 @@\n-wrong\n-b\n"] {
        assert!(apply_diff(&format!("--- a/f\n+++ /dev/null\n{hunk}"), &files).is_err());
    }
    let create = "--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+new\n";
    assert_eq!(
        apply_diff(create, &files),
        Err(PatchError::AlreadyExists("f".into()))
    );
    let created = apply_diff(&create.replace("b/f", "b/empty"), &files).unwrap();
    assert_eq!(created["empty"], "new\n");
    let repeated = apply_diff(&create.replace("b/f", "b/empty"), &created).unwrap();
    assert_eq!(created, repeated);
    let deleted = apply_diff("--- a/f\n+++ /dev/null\n", &files).unwrap();
    assert!(!deleted.contains_key("f"));
    assert_eq!(
        apply_diff("--- a/f\n+++ /dev/null\n", &deleted).unwrap(),
        deleted
    );
}

#[test]
fn mnemonic_git_prefixes_and_literal_no_prefix_paths() {
    let files = Files::from([
        ("a/f".into(), "old\n".into()),
        ("f".into(), "untouched\n".into()),
    ]);
    for (a, b) in [
        ("i/", "w/"),
        ("c/", "i/"),
        ("c/", "w/"),
        ("1/", "2/"),
        ("", ""),
    ] {
        let diff =
            format!("diff --git {a}a/f {b}a/f\n--- {a}a/f\n+++ {b}a/f\n@@ -1 +1 @@\n-old\n+new\n");
        let out = apply_diff(&diff, &files).unwrap();
        assert_eq!(out["a/f"], "new\n");
        assert_eq!(out["f"], "untouched\n");
    }
    let create =
        "diff --git b/f b/f\nnew file mode 100644\n--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+new\n";
    assert_eq!(apply_diff(create, &files).unwrap()["b/f"], "new\n");
}

#[test]
fn add_update_delete_envelopes_accept_only_their_own_syntax() {
    let files = Files::from([("f".into(), "old\n".into())]);
    let patch = "*** Begin Patch\n*** Delete File: f\n*** Add File: f\n+value\n+\n*** Update File: f\n@@ main\n-value\n+new\n*** End of File\n*** End Patch\n";
    assert_eq!(apply_diff(patch, &files).unwrap()["f"], "new\n\n");
    let patch = "*** Begin Patch\n*** Update File: f\n-old\n+new\n*** End Patch";
    assert_eq!(apply_diff(patch, &files).unwrap()["f"], "new\n");
    for body in [
        "*** Delete File: f\n-old",
        "*** Add File: g\nnew",
        "*** Update File: f",
        "*** Add File: f\n+new",
    ] {
        let diff = format!("*** Begin Patch\n{body}\n*** End Patch\n");
        assert!(apply_diff(&diff, &files).is_err());
    }
    assert_eq!(files["f"], "old\n");
}

#[test]
fn git_modes_cover_empty_files() {
    let patch = "diff --git a/new b/new\nnew file mode 100644\nindex 0000000..e69de29\n\
                 diff --git a/gone b/gone\ndeleted file mode 100644\nindex e69de29..0000000\n";
    let files = Files::from([("gone".into(), "".into())]);
    assert_eq!(
        apply_diff(patch, &files).unwrap(),
        Files::from([("new".into(), "".into())])
    );
}

#[test]
fn paths_may_be_quoted_as_octal_utf8_or_contain_spaces() {
    for (name, git_path) in [
        ("f\ttab", r#"f\ttab"#),
        ("dir/雪.txt", r#"dir/\351\233\252.txt"#),
        ("say \"hi\"", r#"say \"hi\""#),
    ] {
        let old = format!("\"a/{git_path}\"");
        let new = format!("\"b/{git_path}\"");
        let diff = format!("diff --git {old} {new}\nindex f..0 100644\n--- {old}\n+++ {new}\n@@ -1 +1 @@\n-a\n+b\n");
        let files = Files::from([(name.into(), "a\n".into())]);
        assert_eq!(apply_diff(&diff, &files).unwrap()[name], "b\n");
    }
    let diff = "diff --git a/a b/c d b/a b/c d\n--- a/a b/c d\tdate\n+++ b/a b/c d\tdate\n@@ -1 +1 @@\n-a\n+b\n";
    let files = Files::from([("a b/c d".into(), "a\n".into())]);
    assert_eq!(apply_diff(diff, &files).unwrap()["a b/c d"], "b\n");
}

#[test]
fn reject_mismatched_headers_and_unsafe_paths() {
    for path in [
        "",
        "../f",
        "x/../f",
        "/tmp/file",
        "./x",
        "a//z",
        "C:/x",
        "dir\\x",
        "x\0y",
    ] {
        let diff = format!("--- /dev/null\n+++ b/{path}\n@@ -0,0 +1 @@\n+hello");
        assert!(apply_diff(&diff, &Files::new()).is_err(), "{path:?}");
    }
    for diff in [
        "diff --git a/a b/a\n--- /dev/null\n+++ b/b\n",
        "diff --git a/a b/a\ndeleted file mode 100644\n--- /dev/null\n+++ b/a\n",
        "--- a/old\n+++ b/new\n",
        "--- /dev/null\n+++ \"b/\\377\"\n",
        "--- /dev/null\n+++ \"b/\\056\\056/outside\"\n",
        "--- /dev/null\n+++ \"b/invalid\\\"\n",
        "--- /dev/null\n+++ \"b/incomplete\n",
        "../outside\n```\ntext\n```",
        "*** Begin Patch\n*** Update File: ../outside\n@@\n-x\n+y\n*** End Patch",
    ] {
        assert!(apply_diff(diff, &Files::new()).is_err(), "{diff:?}");
    }
}

#[test]
fn respect_old_coordinates_and_reject_ambiguous_drift() {
    assert_eq!(edit("x\nx\n", "@@ -2 +2 @@\n-x\n+y\n").unwrap(), "x\ny\n");
    assert_eq!(
        edit("x\nx\n", "@@ -3 +3 @@\n-x\n+y\n"),
        Err(PatchError::Ambiguous("f".into()))
    );
    assert_eq!(
        edit("x\nx\n", "@@\n-x\n+y\n"),
        Err(PatchError::Ambiguous("f".into()))
    );
    assert_eq!(
        edit("x\nold\n", "@@ -90 +90 @@\n-old\n+new\n").unwrap(),
        "x\nnew\n"
    );
    assert_eq!(
        edit("x\nx\n", "@@ -1,0 +2 @@\n+y\n@@ -2 +3 @@\n-x\n+z\n").unwrap(),
        "x\ny\nz\n"
    );
    assert!(edit("x\n", "@@ -3,0 +4 @@\n+y\n").is_err());
}

#[test]
fn malformed_hunks_and_impossible_markers_return_errors() {
    for hunk in [
        "@@ -1 +1,2 @@\n-old\n+new\n",
        "@@ -1 +1 @@\n-old\n+new\n+extra\n",
        "@@ -1,2 +1,2 @@\n-old\n+new\nwrong\n",
        "@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n",
        "@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n",
        "@@ -1844674407370955161600 +1 @@\n-old\n+new\n",
        "@@ -1,0 +1,18446744073709551615 @@\n+x\n",
        "@@ -1 +1 @@\n-old\n+new\n@@ -1 +1 @@\n-old\n+new\n",
        "@@\n+unanchored\n",
        "@@ -1 +1 @@\n-old\n+new\nGIT binary patch\n",
    ] {
        assert!(edit("old\ntail\n", hunk).is_err(), "{hunk:?}");
    }
}

#[test]
fn preserve_untouched_eol_and_distinguish_blank_rows() {
    let before = "α\u{2028}x\nold\r\nsecond\rtail";
    assert_eq!(
        edit(before, "@@ -2,2 +2,2 @@\n-old\n-second\n+new\n+changed\n").unwrap(),
        "α\u{2028}x\nnew\r\nchanged\rtail"
    );
    assert_eq!(edit("", "@@ -0,0 +1 @@\n+\n").unwrap(), "\n");
    assert_eq!(
        edit("x\n", "@@ -1 +1 @@\n-x\n+x\n\\ No newline at end of file\n").unwrap(),
        "x"
    );
    assert_eq!(
        edit("x", "@@ -1 +1 @@\n-x\n\\ No newline at end of file\n+x\n").unwrap(),
        "x\n"
    );
    assert_eq!(edit("x\r\n", "@@ -1 +1 @@\n-x\r\n+x\n").unwrap(), "x\n");
}

#[test]
fn distinguish_header_like_lines_from_section_boundaries() {
    assert_eq!(
        edit("-- old\n", "@@ -1 +1 @@\n--- old\n+++ new\n").unwrap(),
        "++ new\n"
    );
    let patch = "```diff\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+new\n```";
    let files = Files::from([("f".to_owned(), "old\n".into())]);
    assert_eq!(apply_diff(patch, &files).unwrap()["f"], "new\n");
}

#[test]
fn envelopes_apply_in_order_and_require_a_terminator() {
    let patch = "*** Begin Patch\n*** Update File: f\n@@\n-old\n+new\n*** Update File: f\n@@\n-new\n+done\n";
    let files = Files::from([("f".to_owned(), "old\n".into())]);
    assert_eq!(
        apply_diff(&format!("{patch}*** End Patch"), &files).unwrap()["f"],
        "done\n"
    );
    assert!(apply_diff(patch, &files).is_err());
}

#[test]
fn search_requires_a_unique_match_and_preserves_indentation() {
    let block =
        "f\n```py\n<<<<<<< SEARCH\nif x:\n  run()\n=======\nif y:\n  wait()\n>>>>>>> REPLACE\n```";
    let original = "  if x:   \r\n    run()";
    let files = Files::from([("f".to_owned(), original.into())]);
    assert_eq!(
        apply_diff(block, &files).unwrap()["f"],
        "  if y:\r\n    wait()"
    );
    let duplicates = Files::from([("f".to_owned(), format!("{original}\n{original}"))]);
    assert_eq!(
        apply_diff(block, &duplicates),
        Err(PatchError::Ambiguous("f".into()))
    );
    let incomplete = "f\n<<<<<<< SEARCH\n=======\nnew\n";
    assert!(apply_diff(incomplete, &Files::new()).is_err());
    assert!(apply_diff("f\n<<<<<<< SEARCH\n=======\nnew\n>>>>>>> REPLACE", &files).is_err());
    let whole = "`file name`\n```text\r\n\r\n+++ /dev/null\r\n```\n";
    assert_eq!(
        apply_diff(whole, &Files::new()).unwrap()["file name"],
        "\r\n+++ /dev/null\r\n"
    );
}

#[test]
fn git_delete_checks_actual_bytes() {
    let diff = "diff --git a/f b/f\ndeleted file mode 100644\nindex 3367afd..0000000\n--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n";
    let project = |text: &str| Files::from([("f".into(), text.into())]);
    for value in ["old", "old\r\n", "old\r", "old\nextra\n"] {
        assert!(apply_diff(diff, &project(value)).is_err(), "{value:?}");
    }
    assert!(apply_diff(diff, &project("old\n")).unwrap().is_empty());
    let no_end = format!("{diff}\\ No newline at end of file\n");
    assert!(apply_diff(&no_end, &project("old")).unwrap().is_empty());
    let metadata = "diff --git a/f b/f\ndeleted file mode 100644\nindex e69de29..0000000\n";
    assert!(apply_diff(metadata, &project("old\n")).is_err());
}

#[test]
fn indexed_git_insertions_are_literal_even_in_crlf_files() {
    let files = Files::from([("f".into(), "A\r\nB\r\n".into())]);
    let patch = "--- a/f\n+++ b/f\n@@ -1,0 +2 @@ A\n+C\n";
    let git = format!("diff --git a/f b/f\nindex b249e9b..0d15b52 100644\n{patch}");
    assert_eq!(apply_diff(&git, &files).unwrap()["f"], "A\r\nC\nB\r\n");
    assert_eq!(apply_diff(patch, &files).unwrap()["f"], "A\r\nC\r\nB\r\n");
}

#[test]
fn diff_fences_do_not_overwrite_a_one_word_introduction() {
    let files = Files::from([
        ("patch".into(), "keep\n".into()),
        ("f".into(), "old\n".into()),
    ]);
    let body = "--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+new\n";
    let patch = format!("patch\n```diff\n\n{body}```\n");
    let out = apply_diff(&patch, &files).unwrap();
    assert_eq!(out["patch"], "keep\n");
    assert_eq!(out["f"], "new\n");
    let literal = format!("`patch`\n```diff\n{body}```");
    // The line above and the header name different files.
    let error = apply_diff(&literal, &files).unwrap_err();
    assert_eq!(error.code(), "invalid_patch");
    let out = apply_diff(&literal.replace("`patch`", "`f.patch`"), &files).unwrap();
    assert_eq!(out["f.patch"], body);
    assert_eq!(out["f"], "old\n");
    assert!(apply_diff("patch\n```diff\n--- a/f\n```", &files).is_err());
    assert!(apply_diff(&format!("f\n```\nnew\n```\n{patch}"), &files).is_err());
}

#[test]
fn later_blocks_read_the_text_which_earlier_blocks_leave() {
    let block =
        |old: &str, new: &str| format!("<<<<<<< SEARCH\n{old}=======\n{new}>>>>>>> REPLACE\n");
    let apply = |text: &str, blocks: &str| {
        let files = Files::from([("f".into(), text.into())]);
        Ok(apply_diff(&format!("f\n{blocks}"), &files)?["f"].clone())
    };
    let missing = Err(PatchError::NoMatch("f".into()));
    let twice = block("a\n", "b\nc\n") + &block("c\n", "d\n");
    assert_eq!(apply("a\nz\n", &twice).unwrap(), "b\nd\nz\n");
    // Without "b" the text is "a\r\n", a single row.
    let first = block("b\n", "");
    assert_eq!(apply("a\rb\n\n", &first).unwrap(), "a\r\n");
    let joined = format!("{first}{}", block("a\n\n", "x\n"));
    assert_eq!(apply("a\rb\n\n", &joined), missing);
    let long = "x\n".repeat(100);
    assert_eq!(apply(&long, &block(&format!("{long}y\n"), "z\n")), missing);
    let indented = "  x\n".repeat(100);
    assert_eq!(apply(&indented, &block(&long, "z\n")).unwrap(), "  z\n");
}
