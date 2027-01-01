//! The executor contract shared with the JavaScript and Python packages.
use patchling::{
    apply_anchored, apply_diff, changes, plan_anchored, smartapply, Files, PatchError,
};
use serde_json::Value;

fn files(value: &Value) -> Files {
    serde_json::from_value(value.clone()).unwrap()
}

fn cases() -> Vec<Value> {
    let text = include_str!("../../test/fixtures/executor-contract.json");
    let mut fixture: Value = serde_json::from_str(text).unwrap();
    serde_json::from_value(fixture["cases"].take()).unwrap()
}

// Report every differing row at once.
fn check(difference: impl Fn(&Value, &str, &Files) -> Option<String>) {
    let cases = cases();
    assert!(!cases.is_empty());
    let failures: Vec<_> = cases
        .iter()
        .filter_map(|case| {
            let original = files(&case["original"]);
            let found = difference(case, case["diff"].as_str().unwrap(), &original)?;
            Some(format!("{} [{}]: {found}", case["id"], case["rule"]))
        })
        .collect();
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

#[test]
fn anchored() {
    check(|case, diff, original| {
        let expected = &case["anchored"];
        let actual = apply_anchored(diff, original);
        let same = match &actual {
            Ok(updated) => expected["files"].is_object() && *updated == files(&expected["files"]),
            Err(error) => {
                // Invalid carries no path. The fixture names the file if known.
                let path = matches!(error, PatchError::Invalid(_))
                    || error.path() == expected["path"].as_str();
                expected["code"] == error.code() && path
            }
        };
        (!same).then(|| format!("{actual:?}, expected {expected}"))
    });
}

#[test]
fn strict() {
    check(|case, diff, original| {
        let expected = case.get("strict")?;
        let actual = apply_diff(diff, original);
        let same = match &actual {
            Ok(updated) => expected["files"].is_object() && *updated == files(&expected["files"]),
            Err(_) => expected["refused"] == true,
        };
        (!same).then(|| format!("{actual:?}, expected {expected}"))
    });
}

#[test]
fn a_plan_finishes_exactly_the_proposals_that_apply() {
    check(|_, diff, original| {
        let applied = apply_anchored(diff, original);
        let same = match (&applied, plan_anchored(diff, original)) {
            (Ok(updated), Ok(plan)) => plan.pending.is_empty() && plan.files == *updated,
            // A plan keeps a mismatch as a pending file, where a later path can
            // still have a conflict of its own.
            (Err(PatchError::NoMatch(path) | PatchError::Ambiguous(path)), Ok(plan)) => {
                plan.pending.contains(path) && plan.files.get(path) == original.get(path)
            }
            (Err(PatchError::NoMatch(_) | PatchError::Ambiguous(_)), Err(_)) => true,
            (Err(applied), Err(planned)) => *applied == planned,
            _ => false,
        };
        (!same).then(|| format!("{applied:?}"))
    });
}

#[test]
fn changes_hold_exactly_the_files_that_differ() {
    check(|_, diff, original| {
        let changed = changes(diff, original);
        let same = match (&changed, apply_anchored(diff, original)) {
            (Ok(changed), Ok(updated)) => {
                let mut merged = original.clone();
                for (path, text) in changed {
                    match text {
                        Some(text) => merged.insert(path.clone(), text.clone()),
                        None => merged.remove(path),
                    };
                }
                let differs =
                    |(path, text): (&String, &Option<String>)| original.get(path) != text.as_ref();
                merged == updated && changed.iter().all(differs)
            }
            (Err(changed), Err(applied)) => *changed == applied,
            _ => false,
        };
        (!same).then(|| format!("{changed:?}"))
    });
    let files = Files::from([("f".into(), "1\n".into())]);
    let deletion = "--- a/gone\n+++ /dev/null\n";
    assert!(changes(deletion, &files).unwrap().is_empty());
}

#[test]
fn many_hunks_match_as_strictly_as_one() {
    // Enough hunks for the row index. Most rows occur more than once.
    let name = |i: usize| format!("fn f{i}() {{\n    start();\n    run({i});\n}}\n");
    let text: String = (0..200).map(name).collect();
    let hunk = |i: usize| {
        format!("@@\n fn f{i}() {{\n     start();\n-    run({i});\n+    go({i});\n }}\n")
    };
    let diff = |hunks: &str| format!("--- a/f\n+++ b/f\n{hunks}");
    let hunks: String = (0..200).map(hunk).collect();
    let files = Files::from([("f".into(), text.clone())]);
    let expected = text.replace("run(", "go(");
    for apply in [apply_diff, apply_anchored] {
        assert_eq!(apply(&diff(&hunks), &files).unwrap()["f"], expected);
        let late = |hunk: &str| apply(&diff(&format!("{hunks}{hunk}")), &files).unwrap_err();
        assert_eq!(late("@@\n-    lost();\n+x\n").code(), "no_match");
    }
    let repeated = "@@\n     start();\n+x\n";
    let error = apply_anchored(&diff(&format!("{repeated}{hunks}")), &files).unwrap_err();
    assert_eq!(error.code(), "ambiguous");
    // The index also has to find places with a retained comment.
    let noted = text.replace("    run(150)", "    // Keep this note.\n    run(150)");
    let files = Files::from([("f".into(), noted.clone())]);
    let updated = apply_anchored(&diff(&hunks), &files).unwrap();
    assert_eq!(updated["f"], noted.replace("run(", "go("));
}

fn plan(text: &str, diff: &str) -> Result<patchling::AnchoredPlan, PatchError> {
    let names = ["f", "g"].map(|name| (name.to_owned(), text.to_owned()));
    plan_anchored(diff, &Files::from(names))
}

#[test]
fn a_plan_groups_hunks_by_path() {
    let section = |path: &str, from: &str, to: &str| {
        format!("--- a/{path}\n+++ b/{path}\n@@ -1 +1 @@\n-{from}\n+{to}\n")
    };
    let diff = section("g", "1", "2") + &section("f", "0", "2") + &section("g", "0", "3");
    let plan = plan("1\n", &diff).unwrap();
    let order: Vec<_> = plan
        .hunks
        .iter()
        .map(|h| (h.path.as_str(), h.section))
        .collect();
    assert_eq!(order, [("g", 1), ("g", 2), ("f", 1)]);
    assert_eq!(plan.pending, ["g", "f"]);
    assert_eq!(plan.staged["g"], "2\n");
}

#[test]
fn an_ambiguous_hunk_lists_both_sides() {
    let diff = "--- a/f\n+++ b/f\n@@\n b\n+r\n r\n";
    let plan = plan("b\nr\nr\nz\nb\nr\nr\n", diff).unwrap();
    assert_eq!(plan.hunks[0].candidates, [[1, 2], [5, 2], [1, 3], [5, 3]]);
    assert_eq!(plan.hunks[0].reason, Some("ambiguous_match"));
}

#[test]
fn a_blocked_section_is_still_checked() {
    let diff = "--- a/f\n+++ b/f\n@@ -1 +1 @@\n-lost\n+x\n--- a/f\n+++ b/f\n@@ -3,0 +3 @@\n+new\n";
    assert_eq!(plan("1\n", diff).unwrap_err().code(), "invalid_patch");
}

#[test]
fn a_label_finds_an_edit_that_is_already_present() {
    let body =
        |b: &str| format!("class A:\n x\n 1\n y\nclass B:\n x\n {b}\n y\nclass C:\n x\n 1\n y\n");
    let diff =
        "*** Begin Patch\n*** Update File: f\n@@ class B:\n  x\n- 1\n+ 2\n  y\n*** End Patch\n";
    let edited = plan(&body("1"), diff).unwrap();
    assert_eq!(edited.files["f"], body("2"));
    let again = plan(&body("2"), diff).unwrap();
    assert_eq!(again.files["f"], body("2"));
    assert_eq!(again.hunks[0].status, "satisfied");
}

#[test]
fn a_repeated_labelled_patch_never_edits_the_next_block() {
    let diff = "*** Begin Patch\n*** Update File: f\n@@ class A:\n- 1\n+ 2\n*** End Patch\n";
    let once = plan("class A:\n 1\nclass B:\n 1\n", diff).unwrap();
    assert_eq!(once.files["f"], "class A:\n 2\nclass B:\n 1\n");
    let again = plan(&once.files["f"], diff).unwrap();
    assert_eq!(again.hunks[0].reason, Some("label_mismatch"));
    assert_eq!(again.files["f"], once.files["f"]);
}

#[test]
fn text_that_could_hold_an_edit_is_never_dropped() {
    let hunk = "--- a/f\n+++ b/f\n@@ -1 +1 @@\n-1\n+2\n";
    for extra in [
        "GIT binary patch\nliteral 0\n",
        "g\n<<<<<<< SEARCH\n1\n=======\n2\n>>>>>>> REPLACE\n",
        "\n*** Begin Patch\n*** Delete File: g\n*** End Patch\n",
    ] {
        assert!(plan("1\n", &format!("{hunk}{extra}")).is_err(), "{extra:?}");
    }
    let fenced = format!("```diff\n{hunk}```\n");
    for extra in ["g\n```\nnew\n```\n", "```\necho hi\n```\n", hunk] {
        assert!(
            plan("1\n", &format!("{fenced}{extra}")).is_err(),
            "{extra:?}"
        );
    }
    // A path above or in a fence never makes a diff the content of an ordinary file.
    for label in ["```text g.js\n", "`g`\n```diff\n", "g.js\n```\n"] {
        let reply = format!("{label}{hunk}```\n");
        assert_eq!(plan("1\n", &reply).unwrap_err().code(), "invalid_patch");
    }
    let whole = plan("1\n", &format!("```text g.patch\n{hunk}```\n")).unwrap();
    assert_eq!(
        (&*whole.files["f"], &*whole.files["g.patch"]),
        ("1\n", hunk)
    );
}

#[test]
fn smartapply_refuses_context_from_another_block() {
    let text = "def charge(user):\n    limit = 5\n\ndef refund(order):\n    enabled = True\n    send(order)\n";
    let files = Files::from([("f".into(), text.into())]);
    let diff = |name: &str| {
        format!("--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n def {name}(user):\n-    enabled = True\n+    enabled = False\n     bill(user)\n")
    };
    let error = patchling::smartapply(&diff("charge"), &files).unwrap_err();
    assert_eq!(error.code(), "no_match");
    // Nothing in the file contradicts a function that it does not have.
    let updated = patchling::smartapply(&diff("pay"), &files).unwrap();
    assert_eq!(updated["f"], text.replace("True", "False"));
    // A row of the function above says nothing against a place at the top level.
    let text = "fn f() {\n    g();\n}\n// 1\n// 2\n// 3\n// 4\n// 5\n// 6\n// 7\n// 8\n// 9\n// 10\n// old\n";
    let diff = "--- a/f\n+++ b/f\n@@ -2,4 +2,4 @@\n     g();\n }\n \n-// old\n+// new\n";
    let updated = patchling::smartapply(diff, &Files::from([("f".into(), text.into())])).unwrap();
    assert_eq!(updated["f"], text.replace("old", "new"));
}

#[test]
fn a_hunk_above_the_one_before_is_refused() {
    let files = Files::from([("f".into(), "a\nx\nb\nc\na\nx\n".into())]);
    let diff = "--- a/f\n+++ b/f\n@@ -3,2 +3,2 @@\n b\n-c\n+C\n@@ -1,2 +1,2 @@\n a\n-x\n+X\n";
    for apply in [apply_diff, patchling::smartapply] {
        assert_eq!(apply(diff, &files).unwrap_err().code(), "ambiguous");
    }
}

#[test]
fn damaged_file_headers_still_name_the_file() {
    let hunk = "@@ -1 +1 @@\n-1\n+2\n";
    for header in ["-- a/f\n++ b/f\n", "a/f\n+++ b/f\n"] {
        let plan = plan("1\n", &format!("{header}{hunk}")).unwrap();
        assert_eq!(plan.files["f"], "2\n", "{header:?}");
    }
    let bare = plan("1\n", "--- a/f\n+++ b/f\n@@ @@\n-1\n+2\n").unwrap();
    assert_eq!(bare.files["f"], "2\n");
    assert!(plan("1\n", hunk).is_err());
    assert!(plan("1\n", &format!("{hunk}--- a/f\n+++ b/f\n{hunk}")).is_err());
}

#[test]
fn a_mismatch_in_the_first_file_wins() {
    let files = Files::from([("f".into(), "1\n".into()), ("g".into(), "1\n".into())]);
    let diff = "--- a/g\n+++ b/g\n@@\n-lost\n+x\n--- a/f\n+++ b/f\n@@\n-gone\n+x\n";
    let error = patchling::apply_anchored(diff, &files).unwrap_err();
    assert_eq!((error.code(), error.path()), ("no_match", Some("g")));
}

#[test]
fn only_a_plain_code_example_is_a_no_op() {
    let files = Files::from([("f".into(), "1\n".into())]);
    let block = "<<<<<<< SEARCH\n1\n=======\n2\n>>>>>>> REPLACE\n";
    let fence = |body: &str| format!("```python\n{body}```\n");
    let example = format!("The current code is:\n{}", fence("1\n"));
    assert_eq!(patchling::apply_diff(&example, &files).unwrap(), files);
    for lost in [
        fence(block),
        format!("**f**\n{}", fence("2\n")),
        format!("{example}**f**\n{}", fence("2\n")),
        format!("{example}{}", fence(block)),
    ] {
        for apply in [patchling::apply_diff, patchling::smartapply] {
            let error = apply(&lost, &files).unwrap_err();
            assert_eq!(error.code(), "invalid_patch", "{lost:?}");
        }
    }
}

#[test]
fn smartapply_follows_the_rules_for_names_and_edits_beside_a_patch() {
    check(|case, diff, original| {
        let rule = case["rule"].as_str()?;
        if !["P18", "P19", "P20"].contains(&rule) {
            return None;
        }
        // Without a strict result, smartapply may refuse what apply_anchored accepts.
        let expected = case.get("strict").unwrap_or(&case["anchored"]);
        let actual = smartapply(diff, original);
        let same = match &actual {
            Ok(updated) => expected["files"].is_object() && *updated == files(&expected["files"]),
            Err(_) => case.get("strict").is_none() || !expected["files"].is_object(),
        };
        (!same).then(|| format!("{actual:?}, expected {expected}"))
    });
}
