use patchling::model::build_environment;
use patchling::sources::{plan_source_filter, select_sources, SelectionError, SourceDecision};
use patchling::Files;
use serde_json::Value;

#[test]
fn shared_filter_plans() {
    use SourceDecision::*;
    let fixtures: Vec<Value> =
        serde_json::from_str(include_str!("../../test/fixtures/source-plan.json")).unwrap();
    for case in fixtures {
        let files: Files = serde_json::from_value(case["files"].clone()).unwrap();
        let pins: Vec<_> = case["keep"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        let budget = case["budgetBytes"].as_u64().unwrap() as usize;
        let plan = plan_source_filter(&files, &pins, budget).unwrap();
        assert_eq!(
            plan.required_bytes,
            case["requiredBytes"].as_u64().unwrap() as usize
        );
        assert_eq!(
            plan.candidates,
            case["score"]
                .as_array()
                .unwrap()
                .iter()
                .map(|path| path.as_str().unwrap())
                .collect::<Vec<_>>()
        );
        let mut answers = plan.local;
        for &(path, d) in &answers {
            if pins.contains(&path) {
                assert_eq!(d, Required);
            } else {
                assert_eq!(d, Excluded);
                assert!(case["skip"].as_array().unwrap().iter().any(|v| v == path));
            }
        }
        answers.extend(plan.candidates.iter().map(|&p| (p, Yes(0.9))));
        let selected = select_sources(&files, &answers, &pins, budget).unwrap();
        let all: Vec<_> = files.keys().map(|k| (k.as_str(), Yes(0.9))).collect();
        let original = select_sources(&files, &all, &pins, budget).unwrap();
        assert_eq!(selected.files, original.files);
        assert_eq!(selected.source_bytes, original.source_bytes);
    }
}

#[test]
fn invalid_plans_fail_before_classification() {
    use SelectionError::*;
    let files = Files::from([("a".into(), "A".into())]);
    assert_eq!(plan_source_filter(&files, &[], 0).unwrap_err(), ZeroBudget);
    assert_eq!(
        plan_source_filter(&files, &["x"], 19).unwrap_err(),
        InvalidPath
    );
    assert_eq!(
        plan_source_filter(&files, &["a"], 18).unwrap_err(),
        RequiredBytes(19)
    );
}

fn decision(item: &Value) -> SourceDecision {
    use SourceDecision::*;
    match (item["decision"].as_str(), item["skippedReason"].as_str()) {
        (Some("no"), Some("ignored")) => Excluded,
        (Some("no"), _) => No,
        (Some("yes"), Some("oversize")) => Required,
        (Some("yes"), _) if item["failedOpen"] == true => Required,
        (Some("yes"), _) => Yes(item["probability"].as_f64().unwrap_or(0.0)),
        _ => panic!("bad decision fixture"),
    }
}

#[test]
fn shared_source_budgets() {
    let fixtures: Vec<Value> =
        serde_json::from_str(include_str!("../../test/fixtures/source-budget.json")).unwrap();
    for case in fixtures {
        let files: Files = serde_json::from_value(case["files"].clone()).unwrap();
        let items: Vec<_> = case["decisions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| (i["path"].as_str().unwrap(), decision(i)))
            .collect();
        let keep: Vec<_> = case["keep"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().unwrap())
            .collect();
        let limit = case["budgetBytes"].as_u64().unwrap() as usize;
        let selection = select_sources(&files, &items, &keep, limit).unwrap();
        let expected: Files = case["selected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|k| {
                let path = k.as_str().unwrap();
                (path.to_owned(), files[path].clone())
            })
            .collect();
        assert_eq!(selection.files, expected, "{}", case["name"]);
        assert_eq!(
            selection.source_bytes,
            case["sourceBytes"].as_u64().unwrap() as usize
        );
        assert_eq!(
            selection.source_bytes,
            build_environment(&selection.files).len() + usize::from(!selection.files.is_empty())
        );
    }
}

#[test]
fn incomplete_unsafe_or_impossible_selections_are_errors() {
    use SelectionError::*;
    use SourceDecision::*;
    let files = Files::from([("a".into(), "A".into())]);
    let err = |choices: &[(&str, SourceDecision)], pins: &[&str], limit| {
        select_sources(&files, choices, pins, limit).err().unwrap()
    };
    assert_eq!(err(&[], &[], 0), ZeroBudget);
    assert_eq!(err(&[], &["x"], 19), InvalidPath);
    assert_eq!(err(&[("x", No)], &[], 19), InvalidPath);
    assert_eq!(err(&[("a", No), ("a", No)], &[], 19), InvalidPath);
    assert_eq!(err(&[], &[], 19), MissingDecision);
    assert_eq!(err(&[("a", Excluded)], &["a"], 19), ExcludedPin);
    assert_eq!(err(&[("a", Yes(1.0))], &[], 18), NoFit);
    assert_eq!(err(&[("a", Required)], &[], 18), RequiredBytes(19));
    assert_eq!(err(&[], &["a"], 18), RequiredBytes(19));
    for p in [-0.1, 2.0, f64::NAN, f64::INFINITY] {
        assert_eq!(err(&[("a", Yes(p))], &[], 19), InvalidProbability);
    }
}

#[cfg(feature = "http")]
#[test]
fn uncertain_scores_cannot_be_ranked_out_of_the_budget() {
    use patchling::decisions::FileScore;
    use SourceDecision::*;
    let score = |probability| FileScore {
        probability,
        input_tokens: None,
    };
    assert_eq!(score(Some(0.1)).source_decision(0.1), Yes(0.1));
    assert_eq!(score(Some(0.09)).source_decision(0.1), No);
    assert_eq!(score(None).source_decision(0.1), Required);
    assert_eq!(score(Some(f64::NAN)).source_decision(0.1), Required);
    assert_eq!(score(Some(0.95)).source_decision(-0.1), Required);
}
