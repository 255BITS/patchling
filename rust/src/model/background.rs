use super::{ChatOptions, DiffRequest, ModelError};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const URL: &str = "https://api.openai.com/v1/responses";
const READ_LIMIT: Duration = Duration::from_secs(60);

/// Requested target for a single OpenAI background response. The two longer
/// windows select Standard processing and require an eligible model.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum CompletionWindow {
    /// The default processing, for up to 30 minutes.
    #[default]
    Soonest,
    /// Completion within two hours.
    TwoHours,
    /// Completion within eight hours.
    EightHours,
}

impl CompletionWindow {
    fn deadline(self) -> Duration {
        Duration::from_secs(match self {
            Self::Soonest => 1800,
            Self::TwoHours => 9000,
            Self::EightHours => 30600,
        })
    }
}

fn proposal(req: &DiffRequest<'_>, opts: ChatOptions<'_>, window: CompletionWindow) -> Value {
    let mut data = json!({
        "model": req.model, "background": true, "store": false, "instructions": req.system,
        "input": [{"role": "user", "content": req.user}]
    });
    if let Some(limit) = opts.max_tokens {
        data["max_output_tokens"] = json!(limit);
    }
    if let Some(effort) = opts.reasoning_effort.filter(|s| !s.is_empty()) {
        data["reasoning"] = json!({"effort": effort});
    }
    if window != CompletionWindow::Soonest {
        let target = if window == CompletionWindow::TwoHours {
            "2h"
        } else {
            "8h"
        };
        data["service_tier"] = json!("default");
        data["background_options"] = json!({"completion_window": target});
    }
    data
}

fn finished(data: &Value) -> Result<String, ModelError> {
    use ModelError::Incomplete;
    if data["status"] != "completed"
        || !data["error"].is_null()
        || !data["incomplete_details"].is_null()
    {
        return Err(Incomplete);
    }
    let mut text = String::new();
    for item in data["output"].as_array().ok_or(Incomplete)? {
        if item["type"] == "reasoning" {
            continue;
        }
        let phase = &item["phase"];
        if item["type"] != "message"
            || item["role"] != "assistant"
            || item["status"] != "completed"
            || !(phase.is_null() || phase == "commentary" || phase == "final_answer")
        {
            return Err(Incomplete);
        }
        for block in item["content"].as_array().ok_or(Incomplete)? {
            if block["type"] != "output_text" {
                return Err(Incomplete);
            }
            let part = block["text"].as_str().ok_or(Incomplete)?;
            if phase != "commentary" {
                text.push_str(part);
            }
        }
    }
    if text.trim().is_empty() {
        return Err(Incomplete);
    }
    Ok(text)
}

fn response_id(data: &Value) -> Result<&str, ModelError> {
    data["id"]
        .as_str()
        .filter(|id| {
            id.strip_prefix("resp_").is_some_and(|tail| {
                (1..=240).contains(&tail.len())
                    && tail
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
            })
        })
        .ok_or(ModelError::InvalidResponse)
}

enum Read {
    Response(Value),
    Retry(Duration),
}

fn read(mut reply: ureq::http::Response<ureq::Body>, polling: bool) -> Result<Read, ModelError> {
    let status = reply.status().as_u16();
    if polling && matches!(status, 408 | 429 | 500..=599) {
        let retry = reply
            .headers()
            .get("retry-after")
            .and_then(|h| h.to_str().ok())
            .filter(|v| v.len() <= 6 && v.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        return Ok(Read::Retry(Duration::from_secs(retry)));
    }
    if !reply.status().is_success() {
        return Err(ModelError::Http(status));
    }
    let bytes = reply
        .body_mut()
        .read_to_vec()
        .map_err(|_| ModelError::Transport)?;
    serde_json::from_slice(&bytes)
        .map(Read::Response)
        .map_err(|_| ModelError::InvalidResponse)
}

// The transport gets None only for the initial POST. A lost submission
// might still be billed. Only a read of the same response may be retried.
fn run(
    saved_id: Option<&str>,
    on_accepted: impl FnOnce(&str) -> Result<(), ModelError>,
    window: CompletionWindow,
    remaining: impl Fn() -> Duration,
    sleep: impl Fn(Duration),
    mut send: impl FnMut(Option<&str>, Duration) -> Result<Read, ModelError>,
) -> Result<String, ModelError> {
    let budget = || {
        let left = remaining().min(READ_LIMIT);
        if left.is_zero() {
            Err(ModelError::Transport)
        } else {
            Ok(left)
        }
    };
    let mut data = if let Some(id) = saved_id {
        // Start immediately with a GET, including the transient read retry
        // path. Validate the saved ID before it can enter a request URL.
        json!({"id":id,"status":"queued"})
    } else {
        let Read::Response(reply) = send(None, budget()?)? else {
            return Err(ModelError::InvalidResponse);
        };
        reply
    };
    let id = response_id(&data)?.to_owned();
    let mut immediate = saved_id.is_some();
    if !immediate {
        on_accepted(&id)?;
    }
    let mut delay = Duration::from_secs(2);
    while data["status"] == "queued" || data["status"] == "in_progress" {
        if !immediate {
            sleep(delay.min(remaining()));
        }
        immediate = false;
        let limit = if window != CompletionWindow::Soonest && data["status"] == "queued" {
            Duration::from_secs(60)
        } else {
            Duration::from_secs(10)
        };
        delay = (delay + delay / 2).min(limit);
        match send(Some(&id), budget()?) {
            Ok(Read::Response(next)) => {
                if response_id(&next)? != id {
                    return Err(ModelError::InvalidResponse);
                }
                if next["status"] == "in_progress" {
                    delay = delay.min(Duration::from_secs(10));
                }
                data = next;
            }
            Ok(Read::Retry(after)) => delay = delay.max(after),
            Err(ModelError::Transport) => continue,
            Err(other) => return Err(other),
        }
    }
    finished(&data)
}

/// Submit one diff to the OpenAI Responses API. This blocks while polling.
/// OpenAI stores response data temporarily even with `store: false`.
/// `options.timeout` covers the entire operation, defaulting to 30 minutes
/// plus the selected window. A transport error or expiry can leave a paid
/// request running. Calling this again submits a separate proposal.
pub fn openai_background_completion(
    request: &DiffRequest<'_>,
    key: &str,
    options: ChatOptions<'_>,
    window: CompletionWindow,
) -> Result<String, ModelError> {
    openai_background_with_checkpoint(request, key, options, window, |_| Ok(()))
}

/// Submit once and let the caller persist the private ID before the first
/// poll. A callback failure stops polling. It never resubmits the request.
pub fn openai_background_with_checkpoint(
    request: &DiffRequest<'_>,
    key: &str,
    options: ChatOptions<'_>,
    window: CompletionWindow,
    on_accepted: impl FnOnce(&str) -> Result<(), ModelError>,
) -> Result<String, ModelError> {
    execute(
        key,
        options.timeout,
        window,
        None,
        Some(proposal(request, options, window)),
        on_accepted,
    )
}

/// Read a saved OpenAI response with GET only. As with the original
/// completion function, pass the resulting assistant text to extract_diff.
pub fn reconnect_openai_background(
    response_id: &str,
    key: &str,
    timeout: Option<Duration>,
    window: CompletionWindow,
) -> Result<String, ModelError> {
    execute(key, timeout, window, Some(response_id), None, |_| Ok(()))
}

fn execute(
    key: &str,
    timeout: Option<Duration>,
    window: CompletionWindow,
    saved_id: Option<&str>,
    body: Option<Value>,
    on_accepted: impl FnOnce(&str) -> Result<(), ModelError>,
) -> Result<String, ModelError> {
    if key.trim().is_empty() {
        return Err(ModelError::MissingKey);
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into();
    let timeout = timeout.unwrap_or_else(|| window.deadline());
    let start = Instant::now();
    run(
        saved_id,
        on_accepted,
        window,
        || timeout.saturating_sub(start.elapsed()),
        std::thread::sleep,
        |id, left| {
            let auth = format!("Bearer {}", key.trim());
            let response = if let Some(id) = id {
                agent
                    .get(format!("{URL}/{id}"))
                    .header("Authorization", auth)
                    .config()
                    .timeout_global(Some(left))
                    .build()
                    .call()
            } else {
                agent
                    .post(URL)
                    .header("Authorization", auth)
                    .config()
                    .timeout_global(Some(left))
                    .build()
                    .send_json(body.as_ref().ok_or(ModelError::InvalidResponse)?)
            };
            read(response.map_err(|_| ModelError::Transport)?, id.is_some())
        },
    )
}

#[cfg(test)]
mod tests {
    use super::CompletionWindow::*;
    use super::*;
    use std::cell::{Cell, RefCell};

    fn job(status: &str) -> Value {
        json!({"id":"resp_1-A_b", "status":status, "output":[
            {"type":"reasoning"},
            {"type":"message","status":"completed","role":"assistant","phase":"commentary",
             "content":[{"type":"output_text","text":"discard"}]},
            {"type":"message","status":"completed","role":"assistant","phase":"final_answer",
             "content":[{"type":"output_text","text":"pro"},{"type":"output_text","text":"posal"}]}
        ]})
    }

    #[test]
    fn windows_select_standard_without_changing_the_default() {
        let req = DiffRequest::new("environment", "edit", Some("gpt-6.3-astra"));
        let opts = ChatOptions {
            reasoning_effort: Some("xhigh"),
            max_tokens: Some(30000),
            timeout: None,
        };
        let default = proposal(&req, opts, Soonest);
        assert_eq!(
            default,
            json!({
                "model":"gpt-6.3-astra","background":true,"store":false,
                "instructions":req.system,"input":[{"role":"user","content":req.user}],
                "max_output_tokens":30000,"reasoning":{"effort":"xhigh"}
            })
        );
        assert_eq!(Soonest.deadline().as_secs(), 1800);
        for (window, name, deadline) in [(TwoHours, "2h", 9000), (EightHours, "8h", 30600)] {
            let mut expected = default.clone();
            expected["service_tier"] = json!("default");
            expected["background_options"] = json!({"completion_window":name});
            assert_eq!(proposal(&req, opts, window), expected);
            assert_eq!(window.deadline().as_secs(), deadline);
        }
        assert_eq!(
            openai_background_completion(&req, "  ", opts, TwoHours),
            Err(ModelError::MissingKey)
        );
        let no_time = ChatOptions {
            timeout: Some(Duration::ZERO),
            ..opts
        };
        assert_eq!(
            openai_background_completion(&req, "unused", no_time, EightHours),
            Err(ModelError::Transport)
        );
    }

    #[test]
    fn checkpoint_failure_stops_polling_and_reconnect_cannot_post() {
        let mut saved = String::new();
        let mut posts = 0;
        let initial = run(
            None,
            |id| {
                saved = id.to_owned();
                Err(ModelError::Transport)
            },
            Soonest,
            || READ_LIMIT,
            |_| panic!("a failed checkpoint must stop before polling"),
            |id, _| {
                assert!(id.is_none());
                posts += 1;
                Ok(Read::Response(job("queued")))
            },
        );
        assert_eq!(initial, Err(ModelError::Transport));
        assert_eq!(posts, 1);
        assert_eq!(saved, "resp_1-A_b");
        for _ in 0..2 {
            let mut polls = 0;
            let reply = run(
                Some(&saved),
                |_| panic!("reconnect has no new submission"),
                Soonest,
                || READ_LIMIT,
                |_| {},
                |id, _| {
                    assert_eq!(id, Some(saved.as_str()));
                    polls += 1;
                    match polls {
                        1 => Err(ModelError::Transport),
                        2 => Ok(Read::Response(job("in_progress"))),
                        _ => Ok(Read::Response(job("completed"))),
                    }
                },
            );
            assert_eq!(reply.unwrap(), "proposal");
            assert_eq!(polls, 3);
        }
    }

    #[test]
    fn reconnect_checks_the_handle_before_and_after_each_read() {
        for id in ["", "resp_../other", "resp_key?redirect", "invalid"] {
            assert_eq!(
                run(
                    Some(id),
                    |_| unreachable!(),
                    Soonest,
                    || READ_LIMIT,
                    |_| unreachable!(),
                    |_, _| unreachable!(),
                ),
                Err(ModelError::InvalidResponse)
            );
        }
        let result = run(
            Some("resp_old"),
            |_| unreachable!(),
            Soonest,
            || READ_LIMIT,
            |_| panic!("first read should be immediate"),
            |id, _| {
                assert_eq!(id, Some("resp_old"));
                Ok(Read::Response(job("completed")))
            },
        );
        assert_eq!(result, Err(ModelError::InvalidResponse));
        assert_eq!(
            reconnect_openai_background("resp_old", "", None, Soonest),
            Err(ModelError::MissingKey)
        );
    }

    #[test]
    fn one_post_survives_dropped_reads_and_respects_retry_after() {
        let mut posts = 0;
        let mut polls = 0;
        let delays = RefCell::new(Vec::new());
        let out = run(
            None,
            |_| Ok(()),
            TwoHours,
            || TwoHours.deadline(),
            |d| delays.borrow_mut().push(d),
            |id, left| {
                assert_eq!(left, READ_LIMIT);
                if let Some(id) = id {
                    assert_eq!(id, "resp_1-A_b");
                    polls += 1;
                    match polls {
                        1 => Err(ModelError::Transport),
                        2 => Ok(Read::Retry(Duration::from_secs(17))),
                        3..=13 => Ok(Read::Response(job("queued"))),
                        14 => Ok(Read::Response(job("in_progress"))),
                        _ => Ok(Read::Response(job("completed"))),
                    }
                } else {
                    posts += 1;
                    Ok(Read::Response(job("queued")))
                }
            },
        )
        .unwrap();
        assert_eq!(out, "proposal");
        assert_eq!((posts, polls), (1, 15));
        let waits = delays.into_inner();
        assert_eq!(waits[2].as_secs(), 17);
        assert_eq!(waits[13].as_secs(), 60);
        assert_eq!(waits[14].as_secs(), 10);
    }

    #[test]
    fn a_lost_post_or_expired_wait_never_starts_a_second_proposal() {
        for lost in [true, false] {
            let mut sends = vec![];
            let left = Cell::new(Duration::from_secs(4));
            let result = run(
                None,
                |_| Ok(()),
                EightHours,
                || left.get(),
                |d| left.set(left.get() - d),
                |id, budget| {
                    sends.push((id.is_some(), budget.as_secs()));
                    if lost || id.is_some() {
                        Err(ModelError::Transport)
                    } else {
                        Ok(Read::Response(job("queued")))
                    }
                },
            );
            assert_eq!(result, Err(ModelError::Transport));
            assert_eq!(
                sends,
                if lost {
                    vec![(false, 4)]
                } else {
                    vec![(false, 4), (true, 2)]
                }
            );
        }
    }

    #[test]
    fn only_transient_gets_are_retryable() {
        fn reply(code: u16, wait: &str) -> ureq::http::Response<ureq::Body> {
            ureq::http::Response::builder()
                .status(code)
                .header("Retry-After", wait)
                .body(ureq::Body::builder().data("private"))
                .unwrap()
        }
        for code in [408, 429, 500, 503, 599] {
            assert!(matches!(read(reply(code,"12"),true),Ok(Read::Retry(n)) if n.as_secs()==12));
            assert!(
                matches!(read(reply(code,"999999999999"),true),Ok(Read::Retry(n)) if n.is_zero())
            );
            assert!(matches!(read(reply(code,"12"),false),Err(ModelError::Http(n)) if n==code));
        }
        for code in [301, 307, 400, 401, 404] {
            assert!(matches!(read(reply(code,"1"),true),Err(ModelError::Http(n)) if n==code));
        }
        assert!(matches!(
            read(reply(200, "1"), true),
            Err(ModelError::InvalidResponse)
        ));
    }

    #[test]
    fn reject_changed_ids_partial_assistant_text_and_tools() {
        for id in [
            "resp_",
            "resp_a/b",
            "resp_..",
            "other",
            "resp_ok?x",
            "resp_É",
            &format!("resp_{}", "a".repeat(241)),
        ] {
            assert_eq!(
                response_id(&json!({"id":id})),
                Err(ModelError::InvalidResponse)
            );
        }
        assert_eq!(
            run(
                None,
                |_| Ok(()),
                Soonest,
                || READ_LIMIT,
                |_| {},
                |id, _| {
                    let mut data = job("queued");
                    if id.is_some() {
                        data = job("completed");
                        data["id"] = json!("resp_other");
                    }
                    Ok(Read::Response(data))
                }
            ),
            Err(ModelError::InvalidResponse)
        );
        for status in ["failed", "cancelled", "incomplete", "unknown"] {
            assert_eq!(finished(&job(status)), Err(ModelError::Incomplete));
        }
        for (path, value) in [
            ("/error", json!({"message":"private"})),
            ("/incomplete_details", json!({"reason":"limit"})),
            ("/output/2/status", json!("incomplete")),
            ("/output/2/phase", json!("commentary")),
            ("/output/2/phase", json!("unknown")),
            ("/output/2/content/1/type", json!("refusal")),
            ("/output/1/type", json!("function_call")),
            ("/output/2/content/0/text", Value::Null),
        ] {
            let mut data = job("completed");
            data["error"] = Value::Null;
            data["incomplete_details"] = Value::Null;
            *data.pointer_mut(path).unwrap() = value;
            assert_eq!(finished(&data), Err(ModelError::Incomplete));
        }
    }
}
