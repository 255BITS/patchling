//! Print a proposal. The default path is offline, even with a key in the environment.
use patchling::{
    apply_diff,
    model::{build_environment, generate_diff, DiffRequest, ModelError},
    Files,
};

fn complete(request: &DiffRequest<'_>, live: bool) -> Result<String, ModelError> {
    if live {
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

fn run(live: bool) -> Result<(), Box<dyn std::error::Error>> {
    let files = Files::from([("greeting.txt".into(), "Hello!\n".into())]);
    let model = std::env::var("PATCHLING_MODEL").ok();
    let diff = generate_diff(
        &build_environment(&files),
        "Translate the greeting into French.",
        model.as_deref(),
        |request| complete(request, live),
    )?;
    println!("{diff}");
    let preview = apply_diff(&diff, &files)?;
    if preview.len() != 1
        || preview
            .get("greeting.txt")
            .is_none_or(|s| s.trim().is_empty())
        || preview == files
    {
        return Err("Expected a change to greeting.txt alone. Review the proposal.".into());
    }
    println!("Preview: {preview:?}");
    Ok(())
}

fn main() -> std::process::ExitCode {
    use std::process::ExitCode;
    const HELP: &str = "Omit arguments for the recording. --live sends one file to the configured provider and can incur charges. Enable --features http and set PATCHLING_LLM_API_KEY first.";
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let live = match args.as_slice() {
        [] => false,
        [flag] if flag == "--live" => true,
        [flag] if flag == "--help" || flag == "-h" => {
            println!("{HELP}");
            return ExitCode::SUCCESS;
        }
        _ => {
            eprintln!("Use --live alone. {HELP}");
            return ExitCode::FAILURE;
        }
    };
    match run(live) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            match error.downcast_ref::<ModelError>() {
                Some(ModelError::MissingKey) => eprintln!("{HELP}"),
                Some(ModelError::Http(401 | 403)) => {
                    eprintln!("Check your API key and access to the selected model.");
                }
                Some(ModelError::Http(402)) => {
                    eprintln!("Check your provider balance before retrying.");
                }
                Some(ModelError::Incomplete) => {
                    eprintln!("Expected a complete text diff. Check for truncation, refusal or tool calls.");
                }
                Some(ModelError::NoDiff | ModelError::InvalidResponse) => {
                    eprintln!("Check the model and endpoint. Ask for a unified diff.");
                }
                _ => {}
            }
            ExitCode::FAILURE
        }
    }
}
