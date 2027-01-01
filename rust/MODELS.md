# Generate and review a diff in Rust

Run these commands in the `rust` directory. The [example](examples/generate.rs) sends a one-file greeting through the generation and application APIs. By default it supplies a recorded answer, even when you have a key.

```sh
cargo run --locked --example generate
```

You should see a unified diff and a French greeting in the preview. The original map and the working directory stay unchanged.

Run `cargo run --locked --example generate -- --help` for the mode choices. Both provider modes require `--live`. The example checks that the preview changed the greeting and contains only a nonempty `greeting.txt`. Read the proposed translation to check its meaning.

## Use your own client

`model::build_environment(&files)` serializes the full text in path order. Include only files that the provider should receive. `model::generate_diff` passes a `DiffRequest` to your callback once. It returns a proposal for review. The caller chooses whether to apply it.

```rust
use patchling::{apply_diff, Files};
use patchling::model::{build_environment, generate_diff};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let files = Files::from([("a.txt".into(), "red\n".into())]);
    let diff = generate_diff(&build_environment(&files), "Change red to blue", None, |request| {
        assert!(request.user.contains("File: a.txt"));
        Ok("--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-red\n+blue\n".into())
    })?;
    let preview = apply_diff(&diff, &files)?;
    assert_eq!(preview["a.txt"], "blue\n");
    Ok(())
}
```

Pass a model ID as `Some("provider/model")` or use `None` for `tencent/hy4-flash`. See [choosing a model](../README.md#model-selection) for alternatives. The library takes configuration directly. The example reads environment variables.

Return the complete assistant text from the callback. Signal an interrupted response with `Err(ModelError::Incomplete)`. For an async transport, build `DiffRequest::new(environment, goal, model)`, await your own client and call `extract_diff` on the completed text. Rust accepts unified diffs and `*** Begin Patch` envelopes, bare or in closed diff or patch fences. An unclosed fence rejects the reply.

## Use the optional HTTP client

Enable the `http` feature for a blocking OpenAI-compatible chat completions client. It sends the goal, instructions and selected file contents. This command needs a key and can incur charges.

```sh
# Set PATCHLING_LLM_API_KEY in your environment first.
cargo run --locked --features http --example generate -- --live
```

| Example setting | Effect |
| --- | --- |
| `PATCHLING_MODEL` | Overrides the generation model |
| `PATCHLING_LLM_API_KEY` | Provides the bearer token for the selected provider |
| `PATCHLING_LLM_BASE_URL` | Sets the trusted API root, including the version path. Defaults to `https://nano-gpt.com/api/v1/` |
| `PATCHLING_REASONING_EFFORT` | Optional effort supported by the chosen provider and model |

`chat_completion` appends `chat/completions`, disables redirects and uses a 120-second timeout. It requires `finish_reason` to be `stop` and rejects a refusal or a tool call even if the message also contains a complete diff. For a custom transport, check these conditions before returning the text.

Handle `ModelError` separately from `PatchError`. An incomplete reply, a refusal or a tool call returns `ModelError::Incomplete` with no preview. Check your key and model access after HTTP 401 or 403, or your provider balance after HTTP 402. The client never retries automatically. A local patch conflict makes no further requests.

## Direct OpenAI

Set `OPENAI_API_KEY` in the calling process. This example makes one paid request.

```sh
OPENAI_MODEL=gpt-6.3-astra PATCHLING_REASONING_EFFORT=xhigh \
  cargo run --locked --features http --example generate -- --live --openai
```

This mode uses `https://api.openai.com/v1` and defaults to `gpt-6-luna` when
`OPENAI_MODEL` is absent. Keeping the key in the environment alone has no effect
on the offline or NanoGPT example.

In library code, supply the model in `DiffRequest` and pass a key directly to
`openai_completion(&request, &key, options)`. `ChatOptions` accepts optional
`reasoning_effort`, `max_tokens` and `timeout` fields. The client maps the output
limit to `max_completion_tokens` for direct GPT-6 requests. For a different API
root, use `chat_completion_with_options`. The original `chat_completion` function
keeps its existing signature and request format.

### Background proposals

Use the `http` feature for a blocking proposal that polls one OpenAI response.
Pass `CompletionWindow::Soonest` for regular processing. The `TwoHours` and
`EightHours` variants request Standard processing with a
[discounted target on eligible models](https://developers.openai.com/api/docs/guides/background).

```rust,no_run
# #[cfg(not(feature = "http"))]
# fn main() {}
# #[cfg(feature = "http")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use patchling::model::{generate_diff, openai_background_completion, ChatOptions, CompletionWindow};
    let key = std::env::var("OPENAI_API_KEY")?;
    let options = ChatOptions { reasoning_effort: Some("xhigh"), ..Default::default() };
    let diff = generate_diff("File: a.txt\nContent:\nHello!", "Translate into French",
        Some("gpt-6.3-astra"), |request| {
            openai_background_completion(request, &key, options, CompletionWindow::TwoHours)
        })?;
    println!("{diff}");
    Ok(())
}
```

`ChatOptions.timeout` covers both submission and polling. It defaults to the
window plus 30 minutes. OpenAI temporarily retains response data even with
`store: false`. A transport failure or deadline can leave a paid job running.
The client retries transient reads of the same response and never resubmits
the proposal. Calling it again creates a new request.

### Reconnect after an interruption

With `http` enabled, use `openai_background_with_checkpoint` to persist
the private ID before polling. The caller owns durable storage. Record a
request fingerprint, model, start time, phase and input hashes before
submitting. Associate the ID with that record atomically. A callback error
stops the wait and leaves any accepted job on the provider.

```rust,no_run
# #[cfg(feature = "http")]
# mod recoverable {
use patchling::model::{
    extract_diff, generate_diff, openai_background_with_checkpoint,
    reconnect_openai_background, ChatOptions, CompletionWindow, ModelError,
};

fn propose(key: &str, input: &str, save: impl FnOnce(&str) -> Result<(), ModelError>)
    -> Result<String, ModelError>
{
    generate_diff(input, "Translate into French", Some("gpt-6.3-astra"), |request| {
        openai_background_with_checkpoint(
            request, key, ChatOptions::default(), CompletionWindow::Soonest, save,
        )
    })
}

fn recover(key: &str, saved_id: &str) -> Result<String, ModelError> {
    let reply = reconnect_openai_background(saved_id, key, None, CompletionWindow::Soonest)?;
    extract_diff(&reply)
}
# }
# fn main() {}
```

Keep IDs private. Retrieval issues GET requests only and returns completed
assistant text. Use `extract_diff` and check the original input hashes
before applying anything. If no ID was saved or the response has expired,
check provider history before deciding to start another paid request.
