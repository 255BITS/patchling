//! Generate a reviewable diff with a caller-supplied completion function.
//! Applying a diff remains a separate, local operation.

use crate::Files;
use std::fmt;

pub const DEFAULT_MODEL: &str = "xiaomi/mimo-v2.6-flash";
pub const DEFAULT_BASE_URL: &str = "https://nano-gpt.com/api/v1/";

const SYSTEM: &str = concat!(
    "Output a full unified git diff into a \"```diff\" block.\n",
    include_str!("diff-prompt.txt")
);

/// Serialize files in path order with the same framing as the JS and Python APIs.
pub fn build_environment(files: &Files) -> String {
    files
        .iter()
        .map(|(path, text)| format!("File: {path}\nContent:\n{text}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The two messages to send to a chat completion endpoint. Contains project text.
pub struct DiffRequest<'a> {
    pub model: &'a str,
    pub system: &'static str,
    pub user: String,
}

impl<'a> DiffRequest<'a> {
    pub fn new(environment: &str, goal: &str, model: Option<&'a str>) -> Self {
        let model = model.filter(|s| !s.is_empty()).unwrap_or(DEFAULT_MODEL);
        let mut user = format!("{goal}\n{environment}");
        if ["gemini", "google/gemini", "models/gemini"]
            .iter()
            .any(|family| {
                model
                    .strip_prefix(family)
                    .is_some_and(|suffix| suffix.is_empty() || suffix.starts_with('-'))
            })
        {
            user = format!("{SYSTEM}\n{user}");
        }
        Self {
            model,
            system: SYSTEM,
            user,
        }
    }
}

/// Failures do not expose prompts, credentials or response bodies.
#[derive(Debug, PartialEq, Eq)]
pub enum ModelError {
    MissingKey,
    Transport,
    Http(u16),
    InvalidResponse,
    Incomplete,
    NoDiff,
}

impl fmt::Display for ModelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::MissingKey => "missing API key",
            Self::Transport => "chat completion request failed",
            Self::Http(status) => return write!(f, "chat completion returned HTTP {status}"),
            Self::InvalidResponse => "invalid chat completion response",
            Self::Incomplete => "incomplete chat completion or unclosed diff block",
            Self::NoDiff => "no unified diff in chat completion",
        })
    }
}
impl std::error::Error for ModelError {}

/// Extract all complete fenced diffs, retaining significant trailing spaces.
/// A bare unified diff is accepted as well. An open fence rejects the full reply.
pub fn extract_diff(reply: &str) -> Result<String, ModelError> {
    let mut result = String::new();
    let mut inside = false;
    for line in reply.split_inclusive('\n') {
        match (inside, line.trim_end()) {
            (false, "```diff" | "```patch") => inside = true,
            (true, "```") => inside = false,
            (true, _) => result.push_str(line),
            _ => {}
        }
    }
    if inside {
        return Err(ModelError::Incomplete);
    }
    if result.is_empty() {
        result = reply.trim_start_matches(['\r', '\n']).to_owned();
    }
    if !result.starts_with("diff --git ") && !result.starts_with("--- ") {
        return Err(ModelError::NoDiff);
    }
    Ok(result)
}

/// Make exactly one request. The callback must return only completed assistant
/// text, or an error on truncation. No files are modified.
pub fn generate_diff(
    environment: &str,
    goal: &str,
    model: Option<&str>,
    complete: impl FnOnce(&DiffRequest<'_>) -> Result<String, ModelError>,
) -> Result<String, ModelError> {
    extract_diff(&complete(&DiffRequest::new(environment, goal, model))?)
}

#[cfg(feature = "http")]
fn assistant_text(response: &serde_json::Value) -> Result<String, ModelError> {
    let choice = &response["choices"][0];
    let message = &choice["message"];
    let tools = &message["tool_calls"];
    let refusal = &message["refusal"];
    // A provider can report "stop" alongside a tool request or a refusal.
    // Even a syntactically complete diff in that message is not a proposal.
    if choice["finish_reason"] != "stop"
        || !message["function_call"].is_null()
        || (!tools.is_null() && !tools.as_array().is_some_and(Vec::is_empty))
        || (!refusal.is_null() && refusal != "")
    {
        return Err(ModelError::Incomplete);
    }
    message["content"]
        .as_str()
        .map(str::to_owned)
        .ok_or(ModelError::InvalidResponse)
}

/// Send one non-streaming OpenAI-compatible chat completion request. Pass a
/// trusted API base URL, including the version path. Redirects are disabled.
#[cfg(feature = "http")]
pub fn chat_completion(
    request: &DiffRequest<'_>,
    base_url: &str,
    key: &str,
) -> Result<String, ModelError> {
    if key.trim().is_empty() {
        return Err(ModelError::MissingKey);
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(120)))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into();
    let mut response = agent
        .post(format!(
            "{}/chat/completions",
            base_url.trim_end_matches('/')
        ))
        .header("Authorization", format!("Bearer {key}"))
        .send_json(serde_json::json!({
            "model": request.model,
            "messages": [
                {"role":"system","content":request.system},
                {"role":"user","content":request.user}
            ],
            "stream":false,
        }))
        .map_err(|_| ModelError::Transport)?;
    if !response.status().is_success() {
        return Err(ModelError::Http(response.status().as_u16()));
    }
    let data = response
        .body_mut()
        .read_json()
        .map_err(|_| ModelError::InvalidResponse)?;
    assistant_text(&data)
}

#[cfg(test)]
mod tests {
    use super::*;
    const DIFF: &str = "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new  \n";

    #[test]
    fn generation_matches_the_shared_prompt_and_preserves_content() {
        let files = Files::from([("a.txt".into(), "old\n".into())]);
        let env = build_environment(&files);
        let result = generate_diff(&env, "change π", None, |req| {
            assert_eq!(req.model, DEFAULT_MODEL);
            assert_eq!(req.user, "change π\nFile: a.txt\nContent:\nold\n");
            Ok(format!("Summary\n```diff\n{DIFF}```\n"))
        })
        .unwrap();
        assert_eq!(
            crate::apply_diff(&result, &files).unwrap()["a.txt"],
            "new  \n"
        );
        assert_eq!(files["a.txt"], "old\n");
    }

    #[test]
    fn completion_boundaries() {
        assert_eq!(extract_diff(DIFF).unwrap(), DIFF);
        let reply = format!("```diff\n{DIFF}```\nmore\n```diff\n{DIFF}");
        assert_eq!(extract_diff(&reply), Err(ModelError::Incomplete));
        assert_eq!(extract_diff(&(reply + "```")).unwrap(), DIFF.repeat(2));
        assert_eq!(extract_diff("no change"), Err(ModelError::NoDiff));
        assert_eq!(
            generate_diff("", "", Some("other"), |r| {
                assert_eq!(r.model, "other");
                Err(ModelError::Transport)
            }),
            Err(ModelError::Transport)
        );
    }

    #[cfg(feature = "http")]
    #[test]
    fn a_stop_reason_does_not_override_a_tool_call_or_refusal() {
        use serde_json::json;
        let mut response = json!({"choices":[{"finish_reason":"stop","message":{
            "content": DIFF, "refusal": null, "function_call": null, "tool_calls": []
        }}]});
        assert_eq!(assistant_text(&response).unwrap(), DIFF);
        for (field, value) in [
            ("refusal", json!("declined")),
            ("function_call", json!({"name":"lookup"})),
            ("tool_calls", json!([{"type":"function"}])),
        ] {
            response["choices"][0]["message"][field] = value;
            assert_eq!(assistant_text(&response), Err(ModelError::Incomplete));
            response["choices"][0]["message"][field] = json!(null);
        }
        assert_eq!(assistant_text(&response).unwrap(), DIFF);
    }

    #[cfg(feature = "http")]
    #[test]
    fn accepts_only_complete_chat_responses() {
        use serde_json::json;
        let mut response = json!({"choices":[{"message":{"content": DIFF}}]});
        for reason in ["length", "content_filter", "tool_calls", ""] {
            response["choices"][0]["finish_reason"] = json!(reason);
            assert_eq!(assistant_text(&response), Err(ModelError::Incomplete));
        }
        response["choices"][0]["finish_reason"] = json!("stop");
        assert_eq!(assistant_text(&response).unwrap(), DIFF);
        response["choices"][0]["message"]["content"] = json!(null);
        assert_eq!(assistant_text(&response), Err(ModelError::InvalidResponse));
    }
}
