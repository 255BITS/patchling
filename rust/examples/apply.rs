//! Run from the crate directory with `cargo run --example apply`.
use patchling::{apply_diff, smartapply, Files, PatchError};

fn main() -> Result<(), PatchError> {
    let original = Files::from([
        ("catalog.toml".into(), "page_size = 10\r\n".into()),
        (
            "README.md".into(),
            "The catalog lists 10 books per page.\n".into(),
        ),
    ]);
    let proposal = "\
--- a/catalog.toml
+++ b/catalog.toml
@@ -1 +1 @@
-page_size = 10
+page_size = 20
--- a/README.md
+++ b/README.md
@@ -1 +1 @@
-The catalog lists 10 books per page.
+The catalog lists 20 books per page.
";
    let updated = apply_diff(proposal, &original)?;
    assert_eq!(updated["catalog.toml"], "page_size = 20\r\n");
    assert_eq!(
        updated["README.md"],
        "The catalog lists 20 books per page.\n"
    );
    assert_eq!(original["catalog.toml"], "page_size = 10\r\n");
    for (path, text) in &updated {
        println!("{path}\n{text}");
    }

    // A stale second hunk prevents the entire update.
    let stale = proposal.replace("-The catalog lists 10", "-The catalog lists 5");
    assert_eq!(
        apply_diff(&stale, &original),
        Err(PatchError::NoMatch("README.md".into()))
    );
    // Only stale context changed. The line being replaced is still unique.
    let local = Files::from([("catalog.toml".into(), "# Books\npage_size = 10\n".into())]);
    let edit =
        "--- a/catalog.toml\n+++ b/catalog.toml\n@@\n # Titles\n-page_size = 10\n+page_size = 20\n";
    assert!(apply_diff(edit, &local).is_err());
    let recovered = smartapply(edit, &local)?;
    assert_eq!(recovered["catalog.toml"], "# Books\npage_size = 20\n");
    Ok(())
}
