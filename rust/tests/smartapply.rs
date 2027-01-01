use patchling::{apply_diff, smartapply, Files, PatchError};

fn project(text: &str) -> Files {
    Files::from([("f".into(), text.into())])
}

const STALE: &str = "--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n stale\n-target\n+replacement\n";

#[test]
fn unique_replacement_preserves_context_and_local_endings() {
    for (before, after) in [
        (
            "current\r\ntarget\r\ntail\n",
            "current\r\nreplacement\r\ntail\n",
        ),
        ("current\ntarget", "current\nreplacement"),
    ] {
        let files = project(before);
        assert_eq!(
            apply_diff(STALE, &files),
            Err(PatchError::NoMatch("f".into()))
        );
        assert_eq!(smartapply(STALE, &files).unwrap(), project(after));
        assert_eq!(files, project(before));
        let fenced = format!("Patch\n```diff\n{STALE}```");
        assert_eq!(smartapply(&fenced, &files).unwrap(), project(after));
    }
    let patch =
        "*** Begin Patch\n*** Update File: f\n@@\n stale\n-a\n-b\n+A\n+B\n+C\n*** End Patch";
    assert_eq!(
        smartapply(patch, &project("local\na\nb\ntail\n")).unwrap(),
        project("local\nA\nB\nC\ntail\n")
    );
}

#[test]
fn reject_ambiguous_targets_even_if_a_coordinate_looks_right() {
    let files = project("current\ntarget\nother\ntarget\n");
    assert_eq!(
        smartapply(STALE, &files),
        Err(PatchError::Ambiguous("f".into()))
    );
    let exact = STALE.replace(" stale", " current");
    assert_eq!(smartapply(&exact, &files), apply_diff(&exact, &files));
}

#[test]
fn a_wrong_end_of_file_marker_never_moves_an_edit() {
    let files = project("a\nx\nb\na\nx\nb\n");
    let hunk = "--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n a\n-x\n+y\n";
    let marker = "\\ No newline at end of file\n";
    assert_eq!(
        smartapply(&format!("{hunk} b\n"), &files).unwrap(),
        project("a\ny\nb\na\nx\nb\n")
    );
    assert!(smartapply(&format!("{hunk} b\n{marker}"), &files).is_err());
    let added = format!("{}{marker}", hunk.replace(",3", ",2"));
    assert!(smartapply(&added, &project("a\nx\na\nx\n")).is_err());
    // A true marker does not outweigh the line number either.
    let files = project("a\nx\nb\na\nx\nb");
    let marked = format!("{hunk} b\n{marker}");
    for apply in [apply_diff, smartapply] {
        assert!(matches!(
            apply(&marked, &files),
            Err(PatchError::Ambiguous(_))
        ));
        for start in [3, 4, 9] {
            let near = marked.replace("@@ -1,", &format!("@@ -{start},"));
            assert_eq!(apply(&near, &files).unwrap(), project("a\nx\nb\na\ny\nb"));
        }
    }
}

#[test]
fn stale_recovery_cannot_bypass_patch_checks() {
    let files = project("current\ntarget\nkeep\nnext\n");
    let indexed = format!("diff --git a/f b/f\nindex 123..456 100644\n{STALE}");
    assert!(smartapply(&indexed, &files).is_err());
    for hunk in [
        "@@\n stale\n+added\n",
        "@@\n stale\n-target\n",
        "@@\n stale\n-target\n+changed\n keep\n-next\n+last\n",
        "@@\n stale\n-target\n+changed\n@@\n-next\n+last\n",
        "@@\n stale\n-target\n+changed\n\\ No newline at end of file\n",
        "@@\n stale\n-target\n++changed\n",
        "@@\n stale\n-target\n+ \n",
        "@@\n stale\n-target \n+changed\n",
        "@@\n bind(user_id)\n-target\n+use(user_id)\n",
    ] {
        let patch = format!("--- a/f\n+++ b/f\n{hunk}");
        assert!(smartapply(&patch, &files).is_err(), "{hunk:?}");
    }
    let later = format!("{STALE}--- a/f\n+++ /dev/null\n@@ -1 +0,0 @@\n-replacement\n");
    assert!(smartapply(&later, &files).is_err());
    assert!(smartapply("--- /dev/null\n+++ b/f\n@@ -0,0 +1 @@\n+new\n", &files).is_err());
    assert_eq!(files, project("current\ntarget\nkeep\nnext\n"));
}

#[test]
fn doubled_additions_need_an_ordinary_one() {
    let files = project("a\n");
    let doubled = "--- a/f\n+++ b/f\n@@ -1 +1,2 @@\n a\n++x\n";
    assert_eq!(
        smartapply(doubled, &files).unwrap_err().code(),
        "invalid_patch"
    );
    assert_eq!(apply_diff(doubled, &files).unwrap(), project("a\n+x\n"));
    let mixed = "--- a/f\n+++ b/f\n@@ -1 +1,3 @@\n a\n++x\n+y\n";
    assert_eq!(smartapply(mixed, &files).unwrap(), project("a\n+x\ny\n"));
}
