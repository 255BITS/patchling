//! Print a proposal. The default path is offline, even with a key in the environment.
use patchling::{
    apply_diff,
    model::{build_environment, generate_diff, DiffRequest, ModelError},
    Files,
};

fn complete(request: &DiffRequest<'_>) -> Result<String, ModelError> {
    if std::env::args().nth(1).as_deref() == Some("--live") {
        #[cfg(feature = "http")]
        {
            use patchling::model::{chat_completion, DEFAULT_BASE_URL};
            let key = std::env::var("PATCHLING_LLM_API_KEY").map_err(|_| ModelError::MissingKey)?;
            let base =
                std::env::var("PATCHLING_LLM_BASE_URL").unwrap_or_else(|_| DEFAULT_BASE_URL.into());
            return chat_completion(request, &base, &key);
        }
        #[cfg(not(feature = "http"))]
        {
            eprintln!("Enable --features http to run with --live");
            return Err(ModelError::Transport);
        }
    }
    eprintln!("Offline response for {}", request.model);
    Ok(
        "```diff\n--- a/greeting.txt\n+++ b/greeting.txt\n@@ -1 +1 @@\n-Hello!\n+Bonjour !\n```"
            .into(),
    )
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let files = Files::from([("greeting.txt".into(), "Hello!\n".into())]);
    let model = std::env::var("PATCHLING_MODEL").ok();
    let diff = generate_diff(
        &build_environment(&files),
        "Translate the greeting into French.",
        model.as_deref(),
        complete,
    )?;
    println!("{diff}");
    let preview = apply_diff(&diff, &files)?;
    println!("Preview: {preview:?}");
    Ok(())
}
