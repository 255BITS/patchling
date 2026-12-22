//! Development driver for benchmark/differential.py. Read a JSON array of
//! `{"original": {path: text}, "diff": text}` on stdin and print each outcome.
use patchling::{apply_anchored, plan_anchored, AnchoredPlan, Files, HunkDecision, PatchError};
use serde_json::{json, Value};
use std::io::{stdin, stdout, Error};

fn refusal(error: &PatchError) -> Value {
    json!({"code": error.code(), "path": error.path()})
}

fn hunk(d: &HunkDecision) -> Value {
    json!({
        "path": d.path, "section": d.section, "hunk": d.hunk, "ranges": d.ranges,
        "counts": d.counts, "candidates": d.candidates, "status": d.status,
        "method": d.method, "reason": d.reason, "source": d.source, "staged": d.staged,
        "source_line": d.source_line, "column": d.column,
    })
}

fn preview(plan: &AnchoredPlan) -> Value {
    json!({
        "files": plan.files, "staged": plan.staged, "pending": plan.pending,
        "hunks": plan.hunks.iter().map(hunk).collect::<Vec<_>>(),
    })
}

fn main() -> Result<(), Error> {
    let cases: Vec<Value> = serde_json::from_reader(stdin().lock())?;
    let mut results = Vec::with_capacity(cases.len());
    for case in &cases {
        let original: Files = serde_json::from_value(case["original"].clone())?;
        let diff = case["diff"].as_str().unwrap_or_default();
        let applied = apply_anchored(diff, &original);
        let planned = plan_anchored(diff, &original);
        results.push(json!({
            "applied": applied.map_or_else(|e| refusal(&e), |files| json!({"files": files})),
            "planned": planned.map_or_else(|e| refusal(&e), |plan| preview(&plan)),
        }));
    }
    serde_json::to_writer(stdout().lock(), &results)?;
    Ok(())
}
