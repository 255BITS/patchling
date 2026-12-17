//! These fixtures also drive the public Python and JavaScript APIs.
use patchling::{apply_diff, model::DiffRequest, Files};
use serde_json::Value;

fn files(value: &Value) -> Files {
    match value.as_str() {
        Some(text) => Files::from([("f".to_string(), text.to_string())]),
        None => serde_json::from_value(value.clone()).unwrap(),
    }
}

fn check(text: &str) {
    let fixture: Value = serde_json::from_str(text).unwrap();
    let cases = fixture
        .as_array()
        .or_else(|| fixture["cases"].as_array())
        .unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        // Identifier translation and fuzzy smartapply repairs are outside apply_diff.
        if case["status"] == "adapted" {
            continue;
        }
        let original = files(&case["original"]);
        let applied = apply_diff(case["diff"].as_str().unwrap(), &original);
        let id = &case["id"];
        if case["refused"] == true {
            assert!(applied.is_err(), "{id} should have been rejected");
        } else {
            assert_eq!(applied, Ok(files(&case["expected"])), "{id}");
        }
    }
}

#[test]
fn application() {
    check(include_str!("../../test/fixtures/portable-patches.json"));
}

#[test]
fn file_transitions() {
    check(include_str!(
        "../../test/fixtures/parity/patch-transitions.json"
    ));
}

#[test]
fn line_endings() {
    check(include_str!("../../test/fixtures/line-endings.json"));
}

#[test]
fn edit_blocks() {
    check(include_str!("../../test/fixtures/parity/edit-blocks.json"));
}

#[test]
fn shared_generation_contract() {
    let prompts: Value =
        serde_json::from_str(include_str!("../../src/parity/prompts.json")).unwrap();
    let fixture: Value = serde_json::from_str(include_str!(
        "../../test/fixtures/parity/prompt-requests.json"
    ))
    .unwrap();
    for model in fixture["models"].as_array().unwrap() {
        let request = DiffRequest::new("File: a.txt\nold", "change π", model["id"].as_str());
        assert_eq!(
            request.system.split_once('\n').unwrap().1,
            prompts["diffToolPrompt"]
        );
        let user = fixture["diffUser"].as_str().unwrap();
        let expected = if model["repeat"] == true {
            format!("{}\n{user}", request.system)
        } else {
            user.to_owned()
        };
        assert_eq!(request.user, expected);
    }
}

#[test]
fn markdown_context_and_literal_carriage_return_in_generated_diff() {
    let patch =
        "--- a/guide.md\n+++ b/guide.md\n@@ -1,4 +1,4 @@\n ```diff\n old\n ```\n-LF\n+CRLF\r\n";
    let reply = format!("```diff\n{patch}```");
    assert_eq!(patchling::model::extract_diff(&reply).unwrap(), patch);
}

#[test]
fn anchored_recovery() {
    let cases: Value =
        serde_json::from_str(include_str!("../../test/fixtures/anchored-recovery.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let original = files(&case["original"]);
        let result = patchling::apply_anchored(case["diff"].as_str().unwrap(), &original);
        let id = &case["id"];
        if case["refused"] == true {
            assert!(result.is_err(), "{id} should have been rejected");
        } else {
            assert_eq!(result, Ok(files(&case["expected"])), "{id}");
            let plan = patchling::plan_anchored(case["diff"].as_str().unwrap(), &original).unwrap();
            assert_eq!(plan.files, files(&case["expected"]), "{id}");
            assert!(plan.pending.is_empty() && plan.staged.is_empty(), "{id}");
        }
    }
}

#[test]
fn anchored_previews() {
    use serde_json::json;
    let cases: Value =
        serde_json::from_str(include_str!("../../test/fixtures/anchored-recovery.json")).unwrap();
    for case in cases
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["preview"].is_object())
    {
        let id = &case["id"];
        let expected = &case["preview"];
        let original = files(&case["original"]);
        let plan = patchling::plan_anchored(case["diff"].as_str().unwrap(), &original).unwrap();
        assert_eq!(plan.files, files(&expected["files"]), "{id}");
        assert_eq!(plan.staged, files(&expected["staged"]), "{id}");
        assert_eq!(json!(plan.pending), expected["pending"], "{id}");
        let hunks = expected["hunks"].as_array().unwrap();
        assert_eq!(plan.hunks.len(), hunks.len(), "{id}");
        for (d, fields) in plan.hunks.iter().zip(hunks) {
            let actual = json!({
                "path": d.path, "section": d.section, "hunk": d.hunk, "ranges": d.ranges,
                "counts": d.counts, "source": d.source, "staged": d.staged, "candidates": d.candidates,
                "status": d.status, "method": d.method, "reason": d.reason,
                "source_line": d.source_line, "column": d.column,
                "gap_ambiguous": d.gap_ambiguous,
                "gaps": d.gaps.iter().map(|g| json!({
                    "source": g.source, "patch_row": g.patch_row,
                })).collect::<Vec<_>>(),
            });
            for (key, value) in fields.as_object().unwrap() {
                assert_eq!(actual[key], *value, "{id} hunk {} {key}", d.hunk);
            }
        }
    }
}
