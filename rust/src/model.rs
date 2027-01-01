//! Generate a reviewable diff with a caller-supplied completion function.
//! Applying a diff remains a separate, local operation.

use crate::Files;
use std::fmt;

#[cfg(feature = "http")]
mod background;
#[cfg(feature = "http")]
pub use background::{
    openai_background_completion, openai_background_with_checkpoint, reconnect_openai_background,
    CompletionWindow,
};

/// The model for a request that names none.
pub const DEFAULT_MODEL: &str = "tencent/hy4-flash";
/// The default NanoGPT endpoint, including the version path.
pub const DEFAULT_BASE_URL: &str = "https://nano-gpt.com/api/v1/";
/// The direct OpenAI example's opt-in model. The default provider is NanoGPT.
pub const OPENAI_MODEL: &str = "gpt-6-luna";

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
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffRequest<'a> {
    /// The model to call.
    pub model: &'a str,
    /// The system message with the diff format.
    pub system: &'static str,
    /// The user message with the goal and the project text.
    pub user: String,
}

impl<'a> DiffRequest<'a> {
    /// Build the messages. A missing or empty model selects [`DEFAULT_MODEL`].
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelError {
    /// The API key is empty.
    MissingKey,
    /// The request failed before a response arrived.
    Transport,
    /// The endpoint returned this error status.
    Http(u16),
    /// The response is not a chat completion with text.
    InvalidResponse,
    /// The reply was truncated, refused or replaced by a tool call.
    Incomplete,
    /// The reply contains neither a unified diff nor a patch envelope.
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
            Self::NoDiff => "no diff in chat completion",
        })
    }
}
impl std::error::Error for ModelError {}

/// Extract all complete fenced diffs, retaining significant trailing spaces.
/// The fences hold unified diffs or `*** Begin Patch` envelopes. A bare diff or
/// envelope is accepted as well. An open fence rejects the full reply.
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
    if !["diff --git ", "--- ", "*** Begin Patch"]
        .iter()
        .any(|s| result.starts_with(s))
    {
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
    chat_completion_with_options(request, base_url, key, ChatOptions::default())
}

/// Optional chat completion controls. All defaults preserve the original request.
#[cfg(feature = "http")]
#[derive(Clone, Copy, Debug, Default)]
pub struct ChatOptions<'a> {
    /// Provider-specific effort, such as "xhigh" on GPT-6.3 Astra.
    pub reasoning_effort: Option<&'a str>,
    /// Includes reasoning tokens for GPT-6 on the direct OpenAI endpoint.
    pub max_tokens: Option<u32>,
    /// Wall time for the request. Defaults to 120 seconds.
    pub timeout: Option<std::time::Duration>,
}

/// Use a fixed OpenAI origin. The caller supplies the OpenAI key and model.
/// No environment variables or NanoGPT settings are consulted.
#[cfg(feature = "http")]
pub fn openai_completion(
    request: &DiffRequest<'_>,
    key: &str,
    options: ChatOptions<'_>,
) -> Result<String, ModelError> {
    chat_completion_with_options(request, "https://api.openai.com/v1", key, options)
}

#[cfg(feature = "http")]
fn chat_body(
    request: &DiffRequest<'_>,
    base_url: &str,
    options: ChatOptions<'_>,
) -> serde_json::Value {
    use serde_json::json;
    let mut body = json!({
        "model": request.model,
        "messages": [
            {"role":"system","content":request.system},
            {"role":"user","content":request.user}
        ],
        "stream":false,
    });
    if let Some(effort) = options.reasoning_effort.filter(|s| !s.is_empty()) {
        body["reasoning_effort"] = json!(effort);
    }
    if let Some(cap) = options.max_tokens {
        let direct = base_url.parse::<ureq::http::Uri>().is_ok_and(|uri| {
            uri.scheme_str() == Some("https")
                && uri
                    .host()
                    .is_some_and(|host| host.eq_ignore_ascii_case("api.openai.com"))
                && matches!(uri.port_u16(), None | Some(443))
        });
        let gpt6 = request
            .model
            .strip_prefix("gpt-6")
            .is_some_and(|suffix| suffix.is_empty() || suffix.starts_with(['.', '-']));
        let field = if direct && gpt6 {
            "max_completion_tokens"
        } else {
            "max_tokens"
        };
        body[field] = json!(cap);
    }
    body
}

/// Like [`chat_completion`], with explicit control over reasoning, output budget and timeout.
#[cfg(feature = "http")]
pub fn chat_completion_with_options(
    request: &DiffRequest<'_>,
    base_url: &str,
    key: &str,
    options: ChatOptions<'_>,
) -> Result<String, ModelError> {
    if key.trim().is_empty() {
        return Err(ModelError::MissingKey);
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(
            options
                .timeout
                .unwrap_or(std::time::Duration::from_secs(120)),
        ))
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
        .send_json(chat_body(request, base_url, options))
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
        let envelope = "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch\n";
        assert_eq!(extract_diff(envelope).unwrap(), envelope);
        let fenced = extract_diff(&format!("Done.\n```diff\n{envelope}```\n")).unwrap();
        let files = Files::from([("a.txt".into(), "old\n".into())]);
        assert_eq!(
            crate::apply_diff(&fenced, &files).unwrap()["a.txt"],
            "new\n"
        );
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
    fn options_preserve_default_chat_and_only_switch_caps_for_direct_gpt6() {
        use serde_json::json;
        let req = DiffRequest::new("files", "edit", None);
        assert_eq!(
            chat_body(&req, DEFAULT_BASE_URL, ChatOptions::default()),
            json!({
                "model": DEFAULT_MODEL, "stream": false, "messages": [
                    {"role":"system","content":SYSTEM}, {"role":"user","content":"edit\nfiles"}
                ]
            })
        );
        let opts = ChatOptions {
            reasoning_effort: Some("xhigh"),
            max_tokens: Some(4096),
            ..Default::default()
        };
        let astra = DiffRequest::new("", "", Some("gpt-6.3-astra"));
        assert_eq!(
            openai_completion(&astra, " ", opts),
            Err(ModelError::MissingKey)
        );
        let direct = chat_body(&astra, "https://API.OPENAI.COM:443/v1", opts);
        assert_eq!(direct["reasoning_effort"], "xhigh");
        assert_eq!(direct["max_completion_tokens"], 4096);
        assert!(direct.get("max_tokens").is_none());
        for url in [
            DEFAULT_BASE_URL,
            "https://api.openai.com.test/v1",
            "https://api.openai.com:444/v1",
            "http://api.openai.com/v1",
            "https://proxy.test/api.openai.com/v1",
        ] {
            let body = chat_body(&astra, url, opts);
            assert_eq!(body["max_tokens"], 4096);
            assert!(body.get("max_completion_tokens").is_none());
        }
        let similar = DiffRequest::new("", "", Some("gpt-60-local"));
        assert_eq!(
            chat_body(&similar, "https://api.openai.com/v1", opts)["max_tokens"],
            4096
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
