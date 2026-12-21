use std::sync::Arc;

use crate::admin::AdminClient;

pub use gateway_core::content_dlp::{
    ContentScanner, NoOpContentScanner, ReplyDetector, ReplyMasker, StreamMasker, mask_reply,
    reply_stream,
};

#[must_use]
pub fn scanner_from(
    extensions: &crate::extensions::Extensions,
    admin: Arc<dyn AdminClient>,
) -> Option<Arc<dyn ContentScanner>> {
    extensions.content_scanner.map(|factory| factory(admin))
}

#[must_use]
pub fn build_content_scanner(admin: Arc<dyn AdminClient>) -> Option<Arc<dyn ContentScanner>> {
    scanner_from(crate::extensions::current(), admin)
}

pub struct OutboundScan {
    pub reply_masker: Option<Arc<dyn ReplyMasker>>,
    pub redactions: usize,
}

pub const DLP_REDACTIONS_HEADER: &str = "x-ellmgate-dlp-redactions";

pub fn with_redaction_notice(
    mut response: axum::response::Response,
    redactions: usize,
) -> axum::response::Response {
    if redactions == 0 {
        return response;
    }
    if let Ok(value) = axum::http::HeaderValue::from_str(&redactions.to_string()) {
        response.headers_mut().insert(
            axum::http::HeaderName::from_static(DLP_REDACTIONS_HEADER),
            value,
        );
    }
    response
}

#[cfg(test)]
mod redaction_notice_tests {
    use super::*;
    use axum::response::IntoResponse;

    fn notice(redactions: usize) -> Option<String> {
        let response = with_redaction_notice(().into_response(), redactions);
        response
            .headers()
            .get(DLP_REDACTIONS_HEADER)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string)
    }

    #[test]
    fn a_turn_with_nothing_redacted_carries_no_notice() {
        assert_eq!(notice(0), None);
    }

    #[test]
    fn a_redacted_turn_reports_how_many_spans_were_masked() {
        assert_eq!(notice(3).as_deref(), Some("3"));
    }

    #[test]
    fn the_notice_header_is_exposed_to_browsers_or_a_browser_client_can_never_read_it() {
        let main = include_str!("server.rs");
        let cors = main
            .split("expose_headers(")
            .nth(1)
            .and_then(|rest| rest.split("])").next())
            .expect("the cors expose-headers list");
        assert!(
            cors.contains("DLP_REDACTIONS_HEADER") || cors.contains(DLP_REDACTIONS_HEADER),
            "a custom response header is unreadable cross-origin unless it is exposed: {cors}"
        );
    }

    #[test]
    fn every_openai_compatible_surface_attaches_the_notice() {
        for (surface, source) in [
            ("chat", include_str!("routes/chat/streaming/start.rs")),
            ("responses", include_str!("routes/responses.rs")),
        ] {
            assert!(
                source.contains("with_redaction_notice("),
                "{surface} must tell the caller what was redacted"
            );
        }
    }
}

pub const POLICY_WITHHELD_REPLY: &str =
    "The reply was withheld because it matched this organisation's data-protection policy.";

pub const REPLY_WITHHELD: gateway_core::service_refusal::ServiceRefusal =
    gateway_core::service_refusal::ServiceRefusal::new(
        axum::http::StatusCode::UNPROCESSABLE_ENTITY,
        gateway_core::content_dlp::DLP_REPLY_WITHHELD_CODE,
        POLICY_WITHHELD_REPLY,
    );

pub fn first_fresh_message(messages: &[gateway_core::providers::ChatMessage]) -> usize {
    messages
        .iter()
        .rposition(|message| message.role == gateway_core::providers::MessageRole::Assistant)
        .map_or(0, |last| last + 1)
}

#[cfg(test)]
mod fresh_message_tests {
    use super::first_fresh_message;
    use gateway_core::providers::{ChatMessage, MessageRole};

    fn message(role: MessageRole) -> ChatMessage {
        ChatMessage::text(role, String::from("x"))
    }

    #[test]
    fn everything_after_the_last_assistant_turn_is_new_this_turn() {
        let messages = vec![
            message(MessageRole::System),
            message(MessageRole::User),
            message(MessageRole::Assistant),
            message(MessageRole::Tool),
            message(MessageRole::User),
        ];
        assert_eq!(first_fresh_message(&messages), 3);
    }

    #[test]
    fn a_first_turn_is_all_new() {
        let messages = vec![message(MessageRole::System), message(MessageRole::User)];
        assert_eq!(first_fresh_message(&messages), 0);
    }
}

pub async fn scan_outbound_history(
    scanner: &dyn ContentScanner,
    auth: &gateway_core::auth_context::AuthContext,
    ctx: &gateway_core::content_dlp::DlpScanContext,
    messages: &mut [gateway_core::providers::ChatMessage],
) -> crate::error::Result<OutboundScan> {
    let mut reply_masker: Option<Arc<dyn ReplyMasker>> = None;
    let mut redactions = 0usize;
    let fresh_from = first_fresh_message(messages);
    for (index, message) in messages.iter_mut().enumerate() {
        let scan_ctx = if index < fresh_from {
            ctx.as_history()
        } else {
            *ctx
        };
        if let Some(reasoning) = message.reasoning.as_ref() {
            let outcome = scanner.process(auth, &scan_ctx, reasoning.as_str()).await?;
            message.reasoning = Some(
                gateway_core::providers::ReasoningHistory::try_from(outcome.text).map_err(
                    |_| {
                        crate::error::GatewayError::BadRequest(
                            crate::error::BadRequestInfo::with_param(
                                "reasoning history exceeds size limit",
                                "messages.reasoning_content",
                            ),
                        )
                    },
                )?,
            );
            redactions += outcome.redactions;
            if reply_masker.is_none() {
                reply_masker = outcome.reply_masker;
            }
        }
        if message.content.is_empty() {
            continue;
        }
        let outcome = scanner.process(auth, &scan_ctx, &message.content).await?;
        message.content = outcome.text;
        redactions += outcome.redactions;
        if reply_masker.is_none() {
            reply_masker = outcome.reply_masker;
        }
    }
    Ok(OutboundScan {
        reply_masker,
        redactions,
    })
}

#[cfg(test)]
pub(crate) mod outbound_history_tests {
    use super::*;
    use gateway_core::auth_context::AuthContext;
    use gateway_core::ids::{TenantId, UserId};
    use gateway_core::providers::{ChatMessage, MessageRole};
    use std::sync::Mutex;

    pub(crate) struct RecordingScanner {
        seen: Mutex<Vec<String>>,
        needle: Option<String>,
        replacement: String,
        fail: bool,
    }

    impl RecordingScanner {
        fn new(needle: Option<&str>) -> Self {
            Self {
                seen: Mutex::new(Vec::new()),
                needle: needle.map(str::to_string),
                replacement: String::from("[REDACTED]"),
                fail: false,
            }
        }

        fn blocking() -> Self {
            Self {
                seen: Mutex::new(Vec::new()),
                needle: None,
                replacement: String::from("[REDACTED]"),
                fail: true,
            }
        }

        pub(crate) fn seen(&self) -> Vec<String> {
            self.seen.lock().expect("lock").clone()
        }
    }

    #[async_trait::async_trait]
    impl ContentScanner for RecordingScanner {
        async fn process(
            &self,
            _auth: &AuthContext,
            _ctx: &gateway_core::content_dlp::DlpScanContext,
            inbound: &str,
        ) -> crate::error::Result<gateway_core::content_dlp::ScanOutcome> {
            self.seen.lock().expect("lock").push(inbound.to_string());
            if self.fail {
                return Err(crate::error::GatewayError::BadRequest("blocked".into()));
            }
            match &self.needle {
                Some(needle) if inbound.contains(needle.as_str()) => {
                    Ok(gateway_core::content_dlp::ScanOutcome {
                        text: inbound.replace(needle.as_str(), self.replacement.as_str()),
                        reply_masker: Some(Arc::new(NeedleMasker {
                            needle: needle.clone(),
                            replacement: self.replacement.clone(),
                        })),
                        redactions: inbound.matches(needle.as_str()).count(),
                    })
                }
                _ => Ok(gateway_core::content_dlp::ScanOutcome::untouched(inbound)),
            }
        }
    }

    struct NeedleMasker {
        needle: String,
        replacement: String,
    }

    impl ReplyMasker for NeedleMasker {
        fn mask(&self, text: &str) -> String {
            text.replace(self.needle.as_str(), self.replacement.as_str())
        }

        fn stream(&self) -> Box<dyn StreamMasker> {
            Box::new(gateway_core::content_dlp::PassthroughStream)
        }
    }

    pub(crate) fn ctx() -> gateway_core::content_dlp::DlpScanContext {
        gateway_core::content_dlp::DlpScanContext::surface("test")
    }

    pub(crate) fn test_auth() -> AuthContext {
        auth()
    }

    pub(crate) fn recording_scanner(needle: Option<&str>) -> RecordingScanner {
        RecordingScanner::new(needle)
    }

    pub(crate) fn recording_scanner_replacing(needle: &str, replacement: &str) -> RecordingScanner {
        let mut scanner = RecordingScanner::new(Some(needle));
        scanner.replacement = String::from(replacement);
        scanner
    }

    fn auth() -> AuthContext {
        AuthContext::for_test(
            TenantId::new(uuid::Uuid::new_v4()),
            UserId::new(uuid::Uuid::new_v4()),
        )
    }

    fn message(role: MessageRole, content: &str) -> ChatMessage {
        ChatMessage {
            reasoning: None,
            role,
            content: String::from(content),
            tool_calls: None,
            tool_call_id: None,
            attachments: Vec::new(),
        }
    }

    #[tokio::test]
    async fn replayed_reasoning_is_screened_even_when_assistant_content_is_empty() {
        let scanner = RecordingScanner::new(Some("fixture-secret"));
        let mut assistant = message(MessageRole::Assistant, "");
        assistant.reasoning = Some(
            gateway_core::providers::ReasoningHistory::try_from("fixture-secret".to_owned())
                .unwrap(),
        );
        let mut messages = vec![assistant];
        let outcome = scan_outbound_history(&scanner, &auth(), &ctx(), &mut messages)
            .await
            .unwrap();
        assert_eq!(outcome.redactions, 1);
        assert_eq!(
            messages[0].reasoning.as_ref().unwrap().as_str(),
            "[REDACTED]"
        );
        assert!(
            scan_outbound_history(
                &RecordingScanner::blocking(),
                &auth(),
                &ctx(),
                &mut messages
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn every_turn_that_leaves_is_scanned_not_only_the_newest() {
        let scanner = RecordingScanner::new(None);
        let mut messages = vec![
            message(MessageRole::System, "you are helpful"),
            message(MessageRole::User, "turn one"),
            message(MessageRole::Assistant, "reply one"),
            message(MessageRole::Tool, "tool output"),
            message(MessageRole::User, "turn two"),
        ];
        scan_outbound_history(&scanner, &auth(), &ctx(), &mut messages)
            .await
            .expect("scan");
        assert_eq!(
            scanner.seen(),
            vec![
                "you are helpful",
                "turn one",
                "reply one",
                "tool output",
                "turn two"
            ]
        );
    }

    #[tokio::test]
    async fn a_secret_left_in_an_earlier_turn_is_redacted_on_every_later_turn() {
        let scanner = RecordingScanner::new(Some("hunter2"));
        let mut messages = vec![
            message(MessageRole::User, "my key is hunter2"),
            message(MessageRole::Assistant, "noted"),
            message(MessageRole::User, "now refactor it"),
        ];
        let outbound = scan_outbound_history(&scanner, &auth(), &ctx(), &mut messages)
            .await
            .expect("scan");
        assert_eq!(messages[0].content, "my key is [REDACTED]");
        let masker = outbound.reply_masker.expect("a reply masker");
        assert_eq!(masker.mask("echo hunter2"), "echo [REDACTED]");
        assert_eq!(outbound.redactions, 1);
    }

    #[tokio::test]
    async fn a_masker_found_in_several_turns_still_counts_each_value_masked() {
        let scanner = RecordingScanner::new(Some("hunter2"));
        let mut messages = vec![
            message(MessageRole::User, "key hunter2"),
            message(MessageRole::User, "again hunter2"),
        ];
        let outbound = scan_outbound_history(&scanner, &auth(), &ctx(), &mut messages)
            .await
            .expect("scan");
        assert!(outbound.reply_masker.is_some());
        assert_eq!(
            outbound.redactions, 2,
            "the count is per value masked, not per configured term"
        );
        assert_eq!(messages[1].content, "again [REDACTED]");
    }

    #[tokio::test]
    async fn an_empty_turn_is_not_sent_to_the_scanner() {
        let scanner = RecordingScanner::new(None);
        let mut messages = vec![
            message(MessageRole::Assistant, ""),
            message(MessageRole::User, "hello"),
        ];
        scan_outbound_history(&scanner, &auth(), &ctx(), &mut messages)
            .await
            .expect("scan");
        assert_eq!(scanner.seen(), vec!["hello"]);
    }

    #[tokio::test]
    async fn a_blocking_category_refuses_the_whole_turn() {
        let scanner = RecordingScanner::blocking();
        let mut messages = vec![message(MessageRole::User, "anything")];
        assert!(
            scan_outbound_history(&scanner, &auth(), &ctx(), &mut messages)
                .await
                .is_err()
        );
    }
}

pub async fn plant_canary(
    scanner: Option<&dyn ContentScanner>,
    auth: &gateway_core::auth_context::AuthContext,
    messages: &mut Vec<gateway_core::providers::ChatMessage>,
) -> crate::error::Result<()> {
    let Some(scanner) = scanner else {
        return Ok(());
    };
    if !auth.plants_canary_tokens() {
        tracing::debug!(
            event = "canary_plant",
            outcome = "key_opted_out",
            "the integration key does not plant canary tokens"
        );
        return Ok(());
    }
    if let Some(text) = scanner.canary_plant(auth).await? {
        messages.insert(
            0,
            gateway_core::providers::ChatMessage::text(
                gateway_core::providers::MessageRole::System,
                text,
            ),
        );
    }
    Ok(())
}

#[cfg(test)]
mod canary_plant_tests {
    use super::*;
    use gateway_core::auth_context::AuthContext;
    use gateway_core::ids::{TenantId, UserId};
    use gateway_core::providers::{ChatMessage, MessageRole};

    struct Planting;

    #[async_trait::async_trait]
    impl ContentScanner for Planting {
        async fn process(
            &self,
            _auth: &AuthContext,
            _ctx: &gateway_core::content_dlp::DlpScanContext,
            inbound: &str,
        ) -> crate::error::Result<gateway_core::content_dlp::ScanOutcome> {
            Ok(gateway_core::content_dlp::ScanOutcome::untouched(inbound))
        }

        async fn canary_plant(&self, _auth: &AuthContext) -> crate::error::Result<Option<String>> {
            Ok(Some(String::from("planted")))
        }
    }

    fn auth() -> AuthContext {
        AuthContext::for_test(
            TenantId::new(uuid::Uuid::new_v4()),
            UserId::new(uuid::Uuid::new_v4()),
        )
    }

    #[tokio::test]
    async fn a_scanner_that_plants_adds_a_leading_system_message() {
        let mut messages = vec![ChatMessage::text(MessageRole::User, String::from("hello"))];
        plant_canary(Some(&Planting), &auth(), &mut messages)
            .await
            .unwrap_or_else(|error| panic!("{error:?}"));
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, MessageRole::System);
        assert_eq!(messages[0].content, "planted");
    }

    fn key(plant_canary_tokens: bool) -> AuthContext {
        let validated = crate::admin::ValidatedIntegrationKey {
            key_id: uuid::Uuid::new_v4(),
            tenant_id: uuid::Uuid::new_v4().to_string(),
            acting_user_id: uuid::Uuid::new_v4().to_string(),
            agent_registration_id: None,
            role_ids: Vec::new().into(),
            label: String::from("n8n"),
            allowed_model_ids: Vec::new().into(),
            rate_limit_rpm: None,
            ip_allowlist: Vec::new().into(),
            mcp_server_names: Vec::new().into(),
            allow_client_declared_tools: false,
            client_execution_rules: Default::default(),
            plant_canary_tokens,
        };
        AuthContext::integration(
            crate::auth::AuthedUser::from_integration(
                TenantId::new(uuid::Uuid::new_v4()),
                UserId::new(uuid::Uuid::new_v4()),
                String::from("n8n"),
            ),
            validated,
        )
    }

    #[tokio::test]
    async fn a_key_that_opts_out_gets_no_canary_and_a_key_that_keeps_it_does() {
        for (plants, expected) in [(false, 1), (true, 2)] {
            let mut messages = vec![ChatMessage::text(MessageRole::User, String::from("hello"))];
            plant_canary(Some(&Planting), &key(plants), &mut messages)
                .await
                .unwrap_or_else(|error| panic!("{error:?}"));
            assert_eq!(messages.len(), expected, "plant_canary_tokens {plants}");
        }
    }

    #[test]
    fn signed_in_callers_always_plant_and_a_console_without_the_switch_plants_by_default() {
        assert!(auth().plants_canary_tokens());
        let wire: gateway_core::admin::IntegrationKeyValidation =
            serde_json::from_value(serde_json::json!({
                "keyId": uuid::Uuid::new_v4(),
                "tenantId": "tenant",
                "actingUserId": "user",
                "agentRegistrationId": null,
                "roleIds": [],
                "label": "n8n",
                "allowedModelIds": [],
                "rateLimitRpm": null,
                "ipAllowlist": [],
                "mcpServerNames": [],
                "allowClientDeclaredTools": false
            }))
            .unwrap_or_else(|error| panic!("{error}"));
        assert!(wire.plant_canary_tokens);
    }

    #[tokio::test]
    async fn no_scanner_plants_nothing() {
        let mut messages = vec![ChatMessage::text(MessageRole::User, String::from("hello"))];
        plant_canary(None, &auth(), &mut messages)
            .await
            .unwrap_or_else(|error| panic!("{error:?}"));
        assert_eq!(messages.len(), 1);
    }

    #[test]
    fn the_chat_turn_plants_after_the_prompt_scan_so_the_plant_is_never_scanned_as_a_leak() {
        let prepare = include_str!("routes/chat/prepare.rs");
        let scan = prepare.find("scan_outbound_history(").unwrap_or(usize::MAX);
        let plant = prepare.find("plant_canary(").unwrap_or(0);
        assert!(
            scan < plant,
            "the canary must be planted after the outbound prompt scan"
        );
    }
}

pub async fn scan_outbound_texts(
    scanner: &dyn ContentScanner,
    auth: &gateway_core::auth_context::AuthContext,
    ctx: &gateway_core::content_dlp::DlpScanContext,
    texts: &mut [String],
) -> crate::error::Result<usize> {
    let mut redactions = 0;
    for text in texts.iter_mut() {
        if text.is_empty() {
            continue;
        }
        let outcome = scanner.process(auth, ctx, text).await?;
        redactions += outcome.redactions;
        *text = outcome.text;
    }
    Ok(redactions)
}

pub async fn scan_outbound_tool_arguments(
    scanner: &dyn ContentScanner,
    auth: &gateway_core::auth_context::AuthContext,
    ctx: &gateway_core::content_dlp::DlpScanContext,
    arguments: &str,
) -> crate::error::Result<String> {
    if arguments.is_empty() {
        return Ok(String::new());
    }
    let outcome = scanner.process(auth, ctx, arguments).await?;
    let redacted = outcome.text;
    if outcome.reply_masker.is_none() && outcome.redactions == 0 {
        return Ok(redacted);
    }
    if serde_json::from_str::<serde_json::Value>(&redacted).is_err() {
        return Err(crate::error::GatewayError::BadRequest(
            "tool arguments could not be redacted without corrupting them".into(),
        ));
    }
    Ok(redacted)
}

#[cfg(test)]
mod outbound_text_tests {
    use super::outbound_history_tests::*;
    use super::*;

    #[tokio::test]
    async fn every_embedding_input_is_scanned_not_only_the_first() {
        let scanner = recording_scanner(Some("hunter2"));
        let mut texts = vec![
            String::from("clean one"),
            String::from("key hunter2"),
            String::from("clean two"),
        ];
        let redactions = scan_outbound_texts(&scanner, &test_auth(), &ctx(), &mut texts)
            .await
            .expect("scan");
        assert_eq!(redactions, 1);
        assert_eq!(texts[1], "key [REDACTED]");
        assert_eq!(scanner.seen().len(), 3);
    }

    #[tokio::test]
    async fn tool_arguments_are_redacted_when_the_result_is_still_valid_json() {
        let scanner = recording_scanner(Some("hunter2"));
        let redacted =
            scan_outbound_tool_arguments(&scanner, &test_auth(), &ctx(), r#"{"token":"hunter2"}"#)
                .await
                .expect("scan");
        assert_eq!(redacted, r#"{"token":"[REDACTED]"}"#);
    }

    #[tokio::test]
    async fn a_redaction_that_would_corrupt_the_arguments_refuses_the_call() {
        let scanner = recording_scanner_replacing("hunter2", "bro\"ken");
        let error =
            scan_outbound_tool_arguments(&scanner, &test_auth(), &ctx(), r#"{"token":"hunter2"}"#)
                .await
                .expect_err("corrupt arguments must not be sent to a third party");
        assert!(matches!(error, crate::error::GatewayError::BadRequest(_)));
    }

    #[tokio::test]
    async fn arguments_with_nothing_to_redact_pass_through_untouched() {
        let scanner = recording_scanner(Some("hunter2"));
        let redacted =
            scan_outbound_tool_arguments(&scanner, &test_auth(), &ctx(), r#"{"q":"penguins"}"#)
                .await
                .expect("scan");
        assert_eq!(redacted, r#"{"q":"penguins"}"#);
    }
}

#[cfg(test)]
mod dlp_event_record_tests {
    use gateway_core::admin::DlpEventRecord;

    const SECRET: &str = "AKIA1234567890ABCDEF";

    fn record() -> DlpEventRecord {
        DlpEventRecord {
            surface: String::from("chat_prompt"),
            category: String::from("secret_scanning"),
            action: String::from("redact"),
            match_count: 1,
            actor_id: Some(uuid::Uuid::new_v4()),
            integration_key_id: None,
            request_id: Some(uuid::Uuid::new_v4()),
            session_id: None,
            matched_kinds: vec![String::from("aws_access_key")],
        }
    }

    #[test]
    fn an_audit_record_says_what_happened_without_reproducing_the_value() {
        let wire = serde_json::to_string(&record()).expect("serialise");
        assert!(wire.contains("secret_scanning"));
        assert!(wire.contains("redact"));
        assert!(wire.contains("aws_access_key"));
        assert!(
            !wire.contains(SECRET),
            "an audit record must never carry the matched value: {wire}"
        );
    }

    #[test]
    fn the_record_carries_no_field_that_could_hold_content() {
        let wire = serde_json::to_string(&record()).expect("serialise");
        for forbidden in [
            "prompt",
            "content",
            "message",
            "text",
            "inbound",
            "redacted",
            "term",
            "value",
            "secret",
            "authorization",
        ] {
            assert!(
                !wire.contains(&format!("\"{forbidden}\":")),
                "an audit record must carry no `{forbidden}` field: {wire}"
            );
        }
    }

    #[test]
    fn the_wire_shape_is_camel_case_so_the_console_schema_accepts_it() {
        let wire = serde_json::to_string(&record()).expect("serialise");
        for field in ["matchCount", "actorId", "requestId", "matchedKinds"] {
            assert!(wire.contains(field), "missing `{field}`: {wire}");
        }
        assert!(
            !wire.contains("tenantId") && !wire.contains("tenant_id"),
            "the console derives the tenant: {wire}"
        );
    }
}
