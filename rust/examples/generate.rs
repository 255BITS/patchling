//! Print a proposal. The default path is offline, even with a key in the environment.
use patchling::{
    apply_diff,
    model::{build_environment, generate_diff, DiffRequest, ModelError},
    Files,
};

#[derive(Clone, Copy)]
enum Mode {
    Recorded,
    Live,
    OpenAI,
}

fn complete(request: &DiffRequest<'_>, mode: Mode) -> Result<String, ModelError> {
    if !matches!(mode, Mode::Recorded) {
        #[cfg(feature = "http")]
        {
            use patchling::model::{chat_completion_with_options, ChatOptions, DEFAULT_BASE_URL};
            let effort = std::env::var("PATCHLING_REASONING_EFFORT").ok();
            let options = ChatOptions {
                reasoning_effort: effort.as_deref(),
                ..Default::default()
            };
            if matches!(mode, Mode::OpenAI) {
                let key = std::env::var("OPENAI_API_KEY").map_err(|_| ModelError::MissingKey)?;
                return patchling::model::openai_completion(request, &key, options);
            }
            let key = std::env::var("PATCHLING_LLM_API_KEY").map_err(|_| ModelError::MissingKey)?;
            let base =
                std::env::var("PATCHLING_LLM_BASE_URL").unwrap_or_else(|_| DEFAULT_BASE_URL.into());
            return chat_completion_with_options(request, &base, &key, options);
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

fn run(mode: Mode) -> Result<(), Box<dyn std::error::Error>> {
    let files = Files::from([("greeting.txt".into(), "Hello!\n".into())]);
    let model = match mode {
        Mode::OpenAI => Some(
            std::env::var("OPENAI_MODEL")
                .ok()
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| patchling::model::OPENAI_MODEL.into()),
        ),
        _ => std::env::var("PATCHLING_MODEL").ok(),
    };
    let diff = generate_diff(
        &build_environment(&files),
        "Translate the greeting into French.",
        model.as_deref(),
        |request| complete(request, mode),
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
    const HELP: &str = "Omit arguments for the recording. --live uses PATCHLING_LLM_API_KEY with the configured provider. --live --openai uses OPENAI_API_KEY with OpenAI. Both send one file, require --features http and can incur charges.";
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let mode = match args.as_slice() {
        [] => Mode::Recorded,
        [flag] if flag == "--live" => Mode::Live,
        [first, second] if first == "--live" && second == "--openai" => Mode::OpenAI,
        [flag] if flag == "--help" || flag == "-h" => {
            println!("{HELP}");
            return ExitCode::SUCCESS;
        }
        _ => {
            eprintln!("{HELP}");
            return ExitCode::FAILURE;
        }
    };
    match run(mode) {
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
