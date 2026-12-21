use super::*;
use gateway_core::admin::ClientExecutionRules as Rules;

fn rules(shell: bool, script: bool) -> Rules {
    let mut entries = vec![];
    if shell {
        entries.push(
            serde_json::json!({"tool":"shell","operation":"command","path":"command","value":""}),
        );
    }
    if script {
        entries.push(
            serde_json::json!({"tool":"execute","operation":"script","path":"code","value":""}),
        );
    }
    serde_json::from_value(serde_json::Value::Array(entries)).unwrap()
}

fn read_tool() -> ToolDefinition {
    let mut tool = client_declared_tool("function", "read");
    tool.function.parameters = serde_json::json!({
        "type":"object","properties":{
            "path":{"type":"string","description":"fixture"},
            "offset":{"type":"integer"},
            "limit":{"type":"integer","minimum":0}
        }, "required":["path"],"additionalProperties":false
    });
    tool
}

fn read_call(id: &str) -> std::result::Result<ChatEvent, ProviderError> {
    Ok(ChatEvent::ToolCall {
        id: id.into(),
        name: "read".into(),
        arguments: r#"{"path":"."}"#.into(),
    })
}

async fn restricted(wire: WireMode, script: Script) -> StartStreamParams {
    let mut params = profile_params(wire, script, rules(true, false), |fake| {
        fake.client_tool_blocklist = Some(vec!["shell".into()])
    })
    .await;
    params.tools = Some(vec![read_tool()]);
    params
}

#[tokio::test]
async fn explicit_blocks_keep_unrelated_and_unknown_tools_and_do_not_trust_descriptions() {
    for (blocked, expected) in [
        (
            vec![],
            vec!["read", "shell", "execute", "subagent", "custom", "Shell"],
        ),
        (
            vec!["shell"],
            vec!["read", "execute", "subagent", "custom", "Shell"],
        ),
        (
            vec!["execute"],
            vec!["read", "shell", "subagent", "custom", "Shell"],
        ),
        (
            vec!["shell", "execute"],
            vec!["read", "subagent", "custom", "Shell"],
        ),
    ] {
        let params = profile_params(WireMode::OpenAi, vec![], Default::default(), |fake| {
            fake.client_tool_blocklist = Some(blocked.into_iter().map(String::from).collect());
        })
        .await;
        let mut shell = client_declared_tool("function", "shell");
        shell.function.parameters =
            serde_json::json!({"type":"object","properties":{"unexpected":{"type":"string"}}});
        shell.function.description = Some("read only".into());
        let mut body: ChatCompletionBody = serde_json::from_value(serde_json::json!({
            "session_id":Uuid::new_v4(),"model":"fixture","messages":[],
            "tools":[read_tool(), shell,client_declared_tool("function","execute"),client_declared_tool("function","subagent"),client_declared_tool("function","custom"),client_declared_tool("function","Shell")],
            "tool_choice":"auto"
        })).unwrap();
        crate::routes::chat::pre_dispatch_gates::filter_integration_client_tools(
            &params.admin,
            &params.authed,
            Uuid::new_v4(),
            &mut body,
        )
        .await
        .unwrap();
        let names = body
            .tools
            .unwrap()
            .into_iter()
            .map(|t| t.function.name)
            .collect::<Vec<_>>();
        assert_eq!(names, expected);
    }
}

#[tokio::test]
async fn mixed_calls_keep_permitted_siblings_in_order_with_every_block_combination() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        for (profile, shell, code) in [
            (Rules::default(), true, true),
            (rules(true, false), false, true),
            (rules(false, true), true, false),
            (rules(true, true), false, false),
        ] {
            for late in [false, true] {
                for buffered in [false, true] {
                    let script = vec![
                        read_call("first_read"),
                        Ok(ChatEvent::ToolCall {
                            id: "shell_id".into(),
                            name: "shell".into(),
                            arguments: r#"{"command":"ls"}"#.into(),
                        }),
                        Ok(ChatEvent::ToolCall {
                            id: "code_id".into(),
                            name: "execute".into(),
                            arguments: r#"{"code":"fixture"}"#.into(),
                        }),
                        crate::scripted_provider::tool_call("blocked_id", "write"),
                        crate::scripted_provider::tool_call("custom_id", "custom"),
                        read_call("last_read"),
                        done("tool_calls"),
                    ];
                    let mut params = profile_params(
                        wire,
                        script,
                        if late {
                            Rules::default()
                        } else {
                            profile.clone()
                        },
                        |fake| {
                            fake.current_key.as_mut().unwrap().client_execution_rules =
                                profile.clone();
                            fake.client_tool_blocklist = Some(vec!["write".into()]);
                        },
                    )
                    .await;
                    params.tools = Some(
                        ["read", "shell", "execute", "write", "custom"]
                            .into_iter()
                            .map(|n| client_declared_tool("function", n))
                            .collect(),
                    );
                    let (out, frames) = if buffered {
                        (start_buffered_stream(params).await.unwrap(), String::new())
                    } else {
                        frames_of(params).await
                    };
                    let mut expected = vec!["first_read"];
                    if shell {
                        expected.push("shell_id");
                    }
                    if code {
                        expected.push("code_id");
                    }
                    expected.extend(["custom_id", "last_read"]);
                    assert!(!out.errored);
                    assert_eq!(out.finish_reason, "tool_calls");
                    assert_eq!(
                        out.tool_calls
                            .iter()
                            .map(|c| c.id.as_str())
                            .collect::<Vec<_>>(),
                        expected
                    );
                    if !buffered {
                        assert_eq!(frames.contains("shell_id"), shell);
                        assert_eq!(frames.contains("code_id"), code);
                        assert!(frames.contains("custom_id"));
                        assert!(!frames.contains("blocked_id"));
                    }
                }
            }
        }
    }
}

#[tokio::test]
async fn a_forced_blocked_shell_cannot_fall_back_to_a_different_tool() {
    let params = restricted(WireMode::OpenAi, vec![]).await;
    let mut body: ChatCompletionBody = serde_json::from_value(serde_json::json!({
        "session_id":Uuid::new_v4(),"model":"fixture","messages":[],
        "tools":[read_tool(),client_declared_tool("function","shell")],
        "tool_choice":{"type":"function","function":{"name":"shell"}}
    }))
    .unwrap();
    assert!(matches!(
        crate::routes::chat::pre_dispatch_gates::filter_integration_client_tools(
            &params.admin,
            &params.authed,
            Uuid::new_v4(),
            &mut body
        )
        .await,
        Err(GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed))
    ));
}

#[tokio::test]
async fn reviewed_read_is_released_after_completion_in_both_formats() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        let script = || vec![read_call("safe_id"), usage(1, 2), done("tool_calls")];
        let (out, frames) = frames_of(restricted(wire, script()).await).await;
        assert!(!out.errored);
        assert!(frames.contains("safe_id"));
        let buffered = start_buffered_stream(restricted(wire, script()).await)
            .await
            .unwrap();
        assert_eq!(buffered.tool_calls[0].id, "safe_id");
        assert_eq!(buffered.tool_calls[0].function.arguments, r#"{"path":"."}"#);
    }
}

#[tokio::test]
async fn mixed_invalid_or_interrupted_batches_expose_no_call_fields_or_retry() {
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        for case in [1, 2, 3, 4, 5, 7, 8] {
            let script = || {
                let mut events = vec![read_call("first_id")];
                match case {
                    1 => events.push(read_call("first_id")),
                    2 => events.push(Ok(ChatEvent::ToolCall {
                        id: "second_id".into(),
                        name: "read".into(),
                        arguments: "{".into(),
                    })),
                    3 => return events,
                    4 => {
                        events.push(done("length"));
                        return events;
                    }
                    5 => {
                        events.push(Err(ProviderError::Interrupted));
                        return events;
                    }
                    7 => events.push(Ok(ChatEvent::ToolCall {
                        id: "second_id".into(),
                        name: "read".into(),
                        arguments: "x".repeat(65537),
                    })),
                    _ => events.push(Ok(ChatEvent::ToolCall {
                        id: "second_id".into(),
                        name: "read".into(),
                        arguments: r#"{"path":"a","path":"b"}"#.into(),
                    })),
                }
                events.push(done("tool_calls"));
                events
            };
            let (out, frames) = frames_of(restricted(wire, script()).await).await;
            assert!(out.errored && out.tool_calls.is_empty(), "{case}");
            assert!(frames.contains("tool_not_allowed"), "{case}");
            assert!(
                !frames.contains("first_id")
                    && !frames.contains("shell_id")
                    && !frames.contains("function_call_arguments")
            );
            assert!(!failover::primary_attempt_failed(&Ok(out)));
            let buffered = start_buffered_stream(restricted(wire, script()).await)
                .await
                .unwrap();
            assert!(buffered.errored && buffered.tool_calls.is_empty(), "{case}");
        }
    }
}

#[tokio::test]
async fn last_check_refuses_revoked_reassigned_disabled_or_newly_blocked_and_history_replays() {
    for case in 0..8 {
        let mut params = profile_params(
            WireMode::OpenAi,
            vec![read_call("proposed_id"), done("tool_calls")],
            rules(true, false),
            |fake| match case {
                0 => fake.current_key = None,
                1 => fake.current_key.as_mut().unwrap().tenant_id = Uuid::new_v4().to_string(),
                2 => {
                    fake.current_key
                        .as_mut()
                        .unwrap()
                        .allow_client_declared_tools = false
                }
                3 => fake.client_tool_blocklist = Some(vec!["read".to_owned()]),
                4 => fake.allowed_models = Some(vec![]),
                5 => fake.client_tool_blocklist = None,
                6 => fake.current_key.as_mut().unwrap().acting_user_id = Uuid::new_v4().to_string(),
                _ => {}
            },
        )
        .await;
        params.tools = Some(vec![read_tool()]);
        if case == 7 {
            let mut history = ChatMessage::text(MessageRole::Tool, String::new());
            history.tool_call_id = Some("proposed_id".to_owned());
            params.history.push(history);
        }
        let (out, frames) = frames_of(params).await;
        assert!(out.errored && out.tool_calls.is_empty(), "{case}");
        assert!(!frames.contains("proposed_id"));
        assert!(frames.contains("tool_not_allowed"));
    }
}

#[tokio::test(start_paused = true)]
async fn a_stalled_provider_cannot_release_a_complete_looking_call() {
    let mut params = restricted(WireMode::OpenAi, vec![]).await;
    let provider = Arc::new(ScriptedProvider::stalling_after(vec![vec![read_call(
        "must_wait",
    )]]));
    let mut registry = ProviderRegistry::new();
    registry.insert("openai", provider.clone());
    params.providers = Arc::new(registry);
    let (tx, mut rx) = mpsc::channel(32);
    let mut stream = Box::pin(start_step_stream(params, Some(tx), true));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), &mut stream)
            .await
            .is_err()
    );
    assert_eq!(provider.calls(), 1);
    while let Ok(Ok(event)) = rx.try_recv() {
        assert!(!format!("{event:?}").contains("must_wait"));
    }
    tokio::time::advance(std::time::Duration::from_secs(121)).await;
    let out = stream.await.unwrap();
    assert!(out.errored && out.tool_calls.is_empty());
    assert_eq!(
        out.refusal_class.as_deref(),
        Some(gateway_core::error::TOOL_NOT_ALLOWED_CODE)
    );
    assert_eq!(provider.calls(), 1);
}

#[tokio::test]
async fn an_unsupported_adapter_cannot_downgrade_the_profile() {
    let mut params = restricted(WireMode::OpenAi, vec![]).await;
    let mut registry = ProviderRegistry::new();
    registry.insert(
        "openai",
        Arc::new(crate::providers::stubs::NotYetWiredProvider::new("fixture")),
    );
    params.providers = Arc::new(registry);
    let result = start_buffered_stream(params).await;
    assert!(matches!(
        result,
        Err(GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed))
    ));
    assert!(!failover::primary_attempt_failed(&result));
}

#[tokio::test]
async fn mapped_arguments_are_filtered_individually_for_independent_clients() {
    let rules: Rules = serde_json::from_value(serde_json::json!([
        {"tool":"multi","operation":"command","path":"job.shell","value":""},
        {"tool":"worker","operation":"script","path":"input.source","value":""},
        {"tool":"multi","operation":"program","path":"job.argv","value":"runner"},
        {"tool":"dispatcher","operation":"action","path":"op","value":"run"}
    ]))
    .unwrap();
    for wire in [WireMode::OpenAi, WireMode::Responses] {
        for buffered in [false, true] {
            for active in [false, true] {
                let mut script = vec![];
                let mut expected = vec![];
                for (id, name, arguments, denied) in [
                    ("inspect", "multi", r#"{"job":{"list":true}}"#, false),
                    (
                        "blocked_shell",
                        "multi",
                        r#"{"job":{"shell":"fixture"}}"#,
                        true,
                    ),
                    (
                        "blocked_script",
                        "worker",
                        r#"{"input":{"source":"fixture"}}"#,
                        true,
                    ),
                    (
                        "unmapped",
                        "other",
                        r#"{"input":{"source":"fixture"}}"#,
                        false,
                    ),
                    (
                        "blocked_program",
                        "multi",
                        r#"{"job":{"argv":["/bin/runner","file"]}}"#,
                        true,
                    ),
                    (
                        "different",
                        "multi",
                        r#"{"job":{"argv":["reader","runner"]}}"#,
                        false,
                    ),
                    ("invalid_type", "multi", r#"{"job":{"argv":[7]}}"#, true),
                    ("malformed_parent", "worker", r#"{"input":false}"#, true),
                    ("denied_action", "dispatcher", r#"{"op":"run"}"#, true),
                    ("other_action", "dispatcher", r#"{"op":"preview"}"#, false),
                ] {
                    if !active || !denied {
                        expected.push(id);
                    }
                    script.push(Ok(ChatEvent::ToolCall {
                        id: id.into(),
                        name: name.into(),
                        arguments: arguments.into(),
                    }));
                }
                script.push(done("tool_calls"));
                let mut params = profile_params(
                    wire,
                    script,
                    if active {
                        rules.clone()
                    } else {
                        Rules::default()
                    },
                    |_| {},
                )
                .await;
                params.tools = Some(
                    ["multi", "worker", "other", "dispatcher"]
                        .into_iter()
                        .map(|name| client_declared_tool("function", name))
                        .collect(),
                );
                let (out, frames) = if buffered {
                    (start_buffered_stream(params).await.unwrap(), String::new())
                } else {
                    frames_of(params).await
                };
                assert!(!out.errored);
                assert_eq!(
                    out.tool_calls
                        .iter()
                        .map(|call| call.id.as_str())
                        .collect::<Vec<_>>(),
                    expected
                );
                if !buffered && active {
                    assert!(frames.contains("other_action"));
                    assert!(
                        !frames.contains("blocked_")
                            && !frames.contains("denied_action")
                            && !frames.contains("invalid_type")
                    );
                }
            }
        }
    }
}

#[test]
fn invalid_or_ambiguous_mappings_cannot_be_installed() {
    let valid =
        serde_json::json!({"tool":"tool","operation":"command","path":"job.text","value":""});
    for (field, value) in [
        ("path", "a..b"),
        ("path", "x.y.z.a.b.c.d"),
        ("operation", "unknown"),
        ("value", "invalid"),
        ("extra", "value"),
        ("tool", "*"),
    ] {
        let mut rule = valid.clone();
        rule[field] = value.into();
        assert!(serde_json::from_value::<Rules>(serde_json::json!([rule])).is_err());
    }
    for count in [2, 33] {
        assert!(
            serde_json::from_value::<Rules>(serde_json::Value::Array(vec![valid.clone(); count]))
                .is_err()
        );
    }
}
