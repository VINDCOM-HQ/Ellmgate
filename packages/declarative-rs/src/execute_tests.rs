use super::*;
use crate::manifest::Method;
use crate::validate::parse_manifest;
use serde_json::json;
use std::sync::Mutex;

enum Reply {
    Status(u16, Vec<(&'static str, &'static str)>, &'static str),
    Fail,
    Hang,
}

struct Scripted {
    replies: Vec<Reply>,
    seen: Mutex<Vec<RenderedRequest>>,
}

impl Scripted {
    fn new(replies: Vec<Reply>) -> Self {
        Self {
            replies,
            seen: Mutex::new(Vec::new()),
        }
    }

    fn seen(&self) -> Vec<RenderedRequest> {
        self.seen.lock().expect("seen").clone()
    }
}

#[async_trait]
impl HttpExecutor for Scripted {
    async fn send(
        &self,
        request: &RenderedRequest,
        _allowed_hosts: &[String],
        _timeout: Duration,
    ) -> Result<RawResponse, String> {
        let index = {
            let mut seen = self.seen.lock().expect("seen");
            seen.push(request.clone());
            (seen.len() - 1).min(self.replies.len() - 1)
        };
        match &self.replies[index] {
            Reply::Status(status, lines, body) => Ok(RawResponse {
                status: *status,
                field_lines: lines
                    .iter()
                    .map(|(name, value)| (name.to_string(), value.to_string()))
                    .collect(),
                body: body.as_bytes().to_vec(),
            }),
            Reply::Fail => Err(String::from("connection reset")),
            Reply::Hang => {
                tokio::time::sleep(Duration::from_secs(3_600)).await;
                Err(String::from("unreachable"))
            }
        }
    }
}

fn json_ok(body: &'static str) -> Reply {
    Reply::Status(200, vec![("content-type", "application/json")], body)
}

fn tool_from(tools: Value, name: &str) -> Tool {
    let manifest = parse_manifest(&json!({
        "apiVersion": "ellmgate.plugin/v1",
        "name": "acme",
        "description": "Acme",
        "config": { "base_url": "https://api.acme.test" },
        "tools": tools
    }))
    .expect("manifest");
    manifest
        .tools
        .into_iter()
        .find(|tool| tool.name == name)
        .expect("tool")
}

fn single(request: Value) -> Tool {
    tool_from(
        json!([{ "name": "x", "description": "x", "request": request }]),
        "x",
    )
}

async fn run_with(tool: &Tool, args: Value, secrets: Value, executor: &Scripted) -> ExecuteResult {
    let config = BTreeMap::from([(String::from("base_url"), json!("https://api.acme.test"))]);
    let secrets = secrets.as_object().cloned().unwrap_or_default();
    let allowed = vec![String::from("api.acme.test")];
    let invocation = Invocation {
        config: &config,
        secrets: &secrets,
        allowed_hosts: &allowed,
        auth: None,
    };
    let args = args.as_object().cloned().unwrap_or_default();
    execute_tool(tool, &args, &invocation, executor).await
}

async fn run(tool: &Tool, executor: &Scripted) -> ExecuteResult {
    run_with(tool, json!({}), json!({}), executor).await
}

#[tokio::test]
async fn a_single_request_renders_secrets_and_maps_the_response() {
    let executor = Scripted::new(vec![Reply::Status(
        201,
        vec![("content-type", "application/json")],
        r#"{"id":"T-9"}"#,
    )]);
    let tool = tool_from(
        json!([{
            "name": "create", "description": "c",
            "input": { "title": { "type": "string", "required": true } },
            "request": { "method": "POST", "url": "{{config.base_url}}/tickets", "headers": { "Authorization": "Bearer {{secrets.token}}" }, "body": { "title": "{{input.title}}" } },
            "response": { "whenOk": "Created {{response.body.id}}" }
        }]),
        "create",
    );
    let result = run_with(
        &tool,
        json!({ "title": "Down" }),
        json!({ "token": "s3cr3t" }),
        &executor,
    )
    .await;
    assert_eq!(
        result,
        ExecuteResult {
            ok: true,
            output: String::from("Created T-9")
        }
    );
    let seen = executor.seen();
    assert_eq!(seen[0].method, Method::Post);
    assert_eq!(seen[0].header("authorization"), Some("Bearer s3cr3t"));
    assert_eq!(seen[0].header("content-type"), Some("application/json"));
}

#[tokio::test]
async fn a_non_allowlisted_host_is_blocked_before_any_send() {
    let executor = Scripted::new(vec![json_ok("{}")]);
    let tool = single(json!({ "method": "GET", "url": "https://evil.test/x" }));
    let result = run(&tool, &executor).await;
    assert!(!result.ok);
    assert!(result.output.contains("blocked"));
    assert!(executor.seen().is_empty());
}

#[tokio::test]
async fn step_responses_thread_into_later_steps_and_the_mapping() {
    let executor = Scripted::new(vec![
        json_ok(r#"{"id":"U-1","name":"Ada"}"#),
        json_ok(r#"{"ok":true}"#),
    ]);
    let tool = tool_from(
        json!([{
            "name": "assign", "description": "a",
            "input": { "ticket_id": { "type": "string", "required": true }, "email": { "type": "string", "required": true } },
            "steps": [
                { "id": "lookup", "request": { "method": "GET", "url": "{{config.base_url}}/users", "query": { "email": "{{input.email}}" } } },
                { "id": "assign", "request": { "method": "POST", "url": "{{config.base_url}}/tickets/{{input.ticket_id}}/assign", "body": { "assignee_id": "{{steps.lookup.body.id}}" } } }
            ],
            "response": { "whenOk": "Assigned to {{steps.lookup.body.name}}" }
        }]),
        "assign",
    );
    let result = run_with(
        &tool,
        json!({ "ticket_id": "T-1", "email": "ada@x.test" }),
        json!({}),
        &executor,
    )
    .await;
    assert_eq!(result.output, "Assigned to Ada");
    let seen = executor.seen();
    assert!(seen[0].url.ends_with("/users?email=ada%40x.test"));
    assert!(seen[1].url.ends_with("/tickets/T-1/assign"));
    let body: Value =
        serde_json::from_str(seen[1].body.as_deref().unwrap_or("null")).expect("json");
    assert_eq!(body, json!({ "assignee_id": "U-1" }));
}

#[tokio::test]
async fn a_failing_step_stops_the_tool_and_renders_when_error() {
    let executor = Scripted::new(vec![Reply::Status(
        404,
        vec![("content-type", "application/json")],
        r#"{"message":"no user"}"#,
    )]);
    let tool = tool_from(
        json!([{
            "name": "assign", "description": "a",
            "steps": [
                { "id": "lookup", "request": { "method": "GET", "url": "{{config.base_url}}/users" } },
                { "id": "assign", "request": { "method": "POST", "url": "{{config.base_url}}/assign" } }
            ],
            "response": { "whenError": "Lookup failed: {{response.body.message}}" }
        }]),
        "assign",
    );
    let result = run(&tool, &executor).await;
    assert_eq!(
        result,
        ExecuteResult {
            ok: false,
            output: String::from("Lookup failed: no user")
        }
    );
    assert_eq!(executor.seen().len(), 1);
}

#[tokio::test]
async fn repeated_response_header_lines_reach_later_steps_combined() {
    let executor = Scripted::new(vec![
        Reply::Status(
            200,
            vec![
                ("x-cursor", "a"),
                ("content-type", "application/json"),
                ("X-Cursor", "b"),
            ],
            "{}",
        ),
        json_ok("{}"),
    ]);
    let tool = tool_from(
        json!([{
            "name": "page", "description": "p",
            "steps": [
                { "id": "first", "request": { "method": "GET", "url": "{{config.base_url}}/items" } },
                { "id": "next", "request": { "method": "POST", "url": "{{config.base_url}}/items", "body": { "cursor": "{{steps.first.headers.x_cursor | default:\"none\"}}", "all": "{{steps.first.headers}}" } } }
            ]
        }]),
        "page",
    );
    assert!(run(&tool, &executor).await.ok);
    let body: Value =
        serde_json::from_str(executor.seen()[1].body.as_deref().unwrap_or("null")).expect("json");
    assert_eq!(body["all"]["x-cursor"], json!("a, b"));
    assert_eq!(body["cursor"], json!("none"));
}

#[tokio::test]
async fn invalid_arguments_never_send() {
    let executor = Scripted::new(vec![json_ok("{}")]);
    let tool = tool_from(
        json!([{ "name": "x", "description": "x", "input": { "n": { "type": "integer" } }, "request": { "method": "GET", "url": "https://api.acme.test/x" } }]),
        "x",
    );
    let result = run_with(
        &tool,
        json!({ "n": 1.5, "extra": true }),
        json!({}),
        &executor,
    )
    .await;
    assert!(!result.ok);
    assert!(result.output.starts_with("Invalid arguments:"));
    assert!(executor.seen().is_empty());
}

#[tokio::test]
async fn a_transform_renders_without_any_request() {
    let executor = Scripted::new(vec![json_ok("{}")]);
    let tool = tool_from(
        json!([{ "name": "t", "description": "t", "input": { "who": { "type": "string" } }, "transform": { "output": "Hi {{input.who | upper}}" } }]),
        "t",
    );
    let result = run_with(&tool, json!({ "who": "ada" }), json!({}), &executor).await;
    assert_eq!(result.output, "Hi ADA");
    assert!(executor.seen().is_empty());
}

#[tokio::test]
async fn an_oversized_request_fails_before_the_transport() {
    let executor = Scripted::new(vec![json_ok("{}")]);
    let tool = tool_from(
        json!([{ "name": "x", "description": "x", "input": { "blob": { "type": "string" } }, "request": { "method": "POST", "url": "https://api.acme.test/x", "body": { "blob": "{{input.blob}}" } } }]),
        "x",
    );
    let blob = "x".repeat(MAX_REQUEST_BYTES + 1);
    let result = run_with(&tool, json!({ "blob": blob }), json!({}), &executor).await;
    assert!(result.output.contains("size limit"), "{}", result.output);
    assert!(executor.seen().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_transport_that_outlives_the_timeout_fails_the_call() {
    let executor = Scripted::new(vec![Reply::Hang]);
    let tool =
        single(json!({ "method": "GET", "url": "https://api.acme.test/x", "timeoutMs": 50 }));
    let result = run(&tool, &executor).await;
    assert_eq!(
        result.output,
        "Request failed: the declarative call timed out"
    );
}

#[tokio::test]
async fn a_post_without_a_declared_idempotency_header_is_sent_once() {
    let executor = Scripted::new(vec![Reply::Status(503, vec![], ""), json_ok("{}")]);
    let tool = single(
        json!({ "method": "POST", "url": "https://api.acme.test/x", "retry": { "attempts": 3 } }),
    );
    assert!(!run(&tool, &executor).await.ok);
    assert_eq!(executor.seen().len(), 1);
}

#[tokio::test]
async fn a_patch_transport_error_is_not_retried_without_a_declared_header() {
    let executor = Scripted::new(vec![Reply::Fail, json_ok("{}")]);
    let tool = single(
        json!({ "method": "PATCH", "url": "https://api.acme.test/x", "retry": { "attempts": 3 } }),
    );
    let result = run(&tool, &executor).await;
    assert_eq!(result.output, "Request failed: connection reset");
    assert_eq!(executor.seen().len(), 1);
}

#[tokio::test]
async fn a_post_with_a_declared_header_is_retried_with_one_key() {
    let executor = Scripted::new(vec![Reply::Status(503, vec![], ""), json_ok("{}")]);
    let tool = single(json!({
        "method": "POST",
        "url": "https://api.acme.test/x",
        "retry": { "attempts": 3, "idempotencyHeader": "Idempotency-Key" }
    }));
    assert!(run(&tool, &executor).await.ok);
    let seen = executor.seen();
    assert_eq!(seen.len(), 2);
    let first = seen[0].header("Idempotency-Key").map(str::to_string);
    assert!(first.as_ref().is_some_and(|key| key.len() == 36));
    assert_eq!(seen[1].header("idempotency-key").map(str::to_string), first);
}

#[tokio::test]
async fn a_get_honours_a_zero_retry_after_on_429() {
    let executor = Scripted::new(vec![
        Reply::Status(429, vec![("Retry-After", "0")], ""),
        json_ok("{}"),
    ]);
    let tool = single(
        json!({ "method": "GET", "url": "https://api.acme.test/x", "retry": { "attempts": 2 } }),
    );
    assert!(run(&tool, &executor).await.ok);
    assert_eq!(executor.seen().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_retry_after_beyond_the_cap_waits_one_hour_and_then_retries() {
    let executor = Scripted::new(vec![
        Reply::Status(429, vec![("retry-after", "86400")], ""),
        json_ok("{}"),
    ]);
    let tool = single(
        json!({ "method": "GET", "url": "https://api.acme.test/x", "retry": { "attempts": 3 } }),
    );
    let started = tokio::time::Instant::now();
    let result = run(&tool, &executor).await;
    assert!(result.ok);
    assert_eq!(executor.seen().len(), 2);
    assert_eq!(
        started.elapsed(),
        std::time::Duration::from_millis(crate::retry::MAX_RETRY_AFTER_MS)
    );
}

#[tokio::test]
async fn a_put_transport_error_is_retried() {
    let executor = Scripted::new(vec![Reply::Fail, json_ok("{}")]);
    let tool = single(
        json!({ "method": "PUT", "url": "https://api.acme.test/x", "retry": { "attempts": 2 } }),
    );
    assert!(run(&tool, &executor).await.ok);
    assert_eq!(executor.seen().len(), 2);
}
