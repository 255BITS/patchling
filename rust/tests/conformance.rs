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
