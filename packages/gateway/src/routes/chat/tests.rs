use super::*;
use serde_json::json;

const PNG_MAGIC: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
const JPEG_MAGIC: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0];
const PDF_MAGIC: &[u8] = b"%PDF-1.7\n";

#[test]
fn wire_user_hash_is_stable_sha256_hex() {
    let a = wire_user_hash(Some("user-abc")).expect("hash");
    let b = wire_user_hash(Some("user-abc")).expect("hash");
    assert_eq!(a, b);
    assert_eq!(a.len(), 64);
    assert!(wire_user_hash(None).is_none());
    assert!(wire_user_hash(Some("")).is_none());
}

#[test]
fn legit_raster_and_pdf_signatures_pass() {
    assert!(verify_magic_bytes("image/png", PNG_MAGIC).is_ok());
    assert!(verify_magic_bytes("image/jpeg", JPEG_MAGIC).is_ok());
    assert!(verify_magic_bytes("image/jpg", JPEG_MAGIC).is_ok());
    assert!(verify_magic_bytes("image/gif", b"GIF89a....").is_ok());
    let mut webp = Vec::from(*b"RIFF");
    webp.extend_from_slice(&[0, 0, 0, 0]);
    webp.extend_from_slice(b"WEBP");
    assert!(verify_magic_bytes("image/webp", &webp).is_ok());
    assert!(verify_magic_bytes("application/pdf", PDF_MAGIC).is_ok());
}

#[test]
fn declared_png_with_wrong_bytes_is_rejected() {
    assert!(verify_magic_bytes("image/png", b"#!/bin/sh\necho hi").is_err());
}

#[test]
fn unknown_mime_fails_closed() {
    for mime in [
        "image/svg+xml",
        "image/avif",
        "image/heic",
        "application/octet-stream",
        "text/html",
    ] {
        assert!(
            verify_magic_bytes(mime, PNG_MAGIC).is_err(),
            "{mime} must fail closed"
        );
    }
}

#[test]
fn chat_body_accepts_full_reasoning_effort_allowlist() {
    for wire in ["none", "minimal", "low", "medium", "high", "xhigh"] {
        let body: ChatCompletionBody = serde_json::from_value(json!({
            "session_id": Uuid::now_v7(),
            "model": "gpt-5",
            "messages": [{ "role": "user", "content": "hey" }],
            "reasoning_effort": wire,
        }))
        .expect(wire);
        assert_eq!(body.reasoning_effort.map(|e| e.as_str()), Some(wire));
    }
}

#[test]
fn chat_body_rejects_reasoning_effort_outside_allowlist() {
    for wire in ["extreme", "x-high", "High", ""] {
        let result = serde_json::from_value::<ChatCompletionBody>(json!({
            "session_id": Uuid::now_v7(),
            "model": "gpt-5",
            "messages": [{ "role": "user", "content": "hey" }],
            "reasoning_effort": wire,
        }));
        assert!(result.is_err(), "{wire} must be rejected");
    }
}

#[test]
fn usage_frame_omits_optional_fields_when_absent() {
    let frame = serde_json::to_value(turn_usage(12, 34, None, None, None)).expect("usage json");
    let obj = frame.as_object().expect("object");
    assert_eq!(obj["promptTokens"], 12);
    assert_eq!(obj["completionTokens"], 34);
    assert!(!obj.contains_key("reasoningTokens"));
    assert!(!obj.contains_key("cacheReadTokens"));
    assert!(!obj.contains_key("cacheWriteTokens"));
    assert_eq!(obj.len(), 2, "no extra keys when all optionals are None");
}

#[test]
fn usage_frame_includes_optional_fields_when_present() {
    let frame = serde_json::to_value(turn_usage(1000, 40, Some(12), Some(900), Some(50)))
        .expect("usage json");
    let obj = frame.as_object().expect("object");
    assert_eq!(obj["promptTokens"], 1000);
    assert_eq!(obj["completionTokens"], 40);
    assert_eq!(obj["reasoningTokens"], 12);
    assert_eq!(obj["cacheReadTokens"], 900);
    assert_eq!(obj["cacheWriteTokens"], 50);
}

#[test]
fn usage_frame_includes_only_reported_subset() {
    let frame =
        serde_json::to_value(turn_usage(1000, 40, None, Some(900), None)).expect("usage json");
    let obj = frame.as_object().expect("object");
    assert!(!obj.contains_key("reasoningTokens"));
    assert_eq!(obj["cacheReadTokens"], 900);
    assert!(!obj.contains_key("cacheWriteTokens"));
    assert_eq!(obj.len(), 3);
}

#[test]
fn should_post_chat_usage_when_tokens_reported() {
    assert!(should_post_chat_usage(false, 10, 0));
    assert!(should_post_chat_usage(false, 0, 5));
}

#[test]
fn should_post_chat_usage_when_assistant_persisted_without_provider_usage() {
    assert!(should_post_chat_usage(true, 0, 0));
}

#[test]
fn a_failed_attempt_with_no_output_and_no_tokens_posts_no_record() {
    assert!(!should_post_chat_usage(false, 0, 0));
}

#[test]
fn should_not_post_chat_usage_when_nothing_persisted_and_no_tokens() {
    assert!(!should_post_chat_usage(false, 0, 0));
}

fn model(provider: &str, id: &str) -> ModelInfo {
    ModelInfo {
        provider_id: provider.to_string(),
        model_id: id.to_string(),
    }
}

#[test]
fn resolve_model_id_only_when_no_provider_hint() {
    let allowed = vec![model("openai", "gpt-4o"), model("anthropic", "claude-3")];
    let got = resolve_model(&allowed, "gpt-4o", None).expect("resolves");
    assert_eq!(got.provider_id, "openai");
    assert_eq!(got.model_id, "gpt-4o");
}

#[test]
fn resolve_provider_id_picks_exact_pair_on_duplicate_model_id() {
    let allowed = vec![model("openai", "gpt-4o"), model("self-hosted", "gpt-4o")];
    let openai = resolve_model(&allowed, "gpt-4o", Some("openai")).expect("openai pair");
    assert_eq!(openai.provider_id, "openai");
    let selfhosted =
        resolve_model(&allowed, "gpt-4o", Some("self-hosted")).expect("self-hosted pair");
    assert_eq!(selfhosted.provider_id, "self-hosted");
}

#[test]
fn resolve_provider_id_no_match_is_not_available_no_fallback() {
    let allowed = vec![model("openai", "gpt-4o"), model("self-hosted", "gpt-4o")];
    assert!(
        resolve_model(&allowed, "gpt-4o", Some("azure")).is_none(),
        "unmatched provider must not silently route to another provider"
    );
}

#[test]
fn resolve_model_id_only_is_deterministic_across_duplicates() {
    let order_a = vec![model("zeta", "gpt-4o"), model("alpha", "gpt-4o")];
    let order_b = vec![model("alpha", "gpt-4o"), model("zeta", "gpt-4o")];
    assert_eq!(
        resolve_model(&order_a, "gpt-4o", None).unwrap().provider_id,
        "alpha"
    );
    assert_eq!(
        resolve_model(&order_b, "gpt-4o", None).unwrap().provider_id,
        "alpha"
    );
}

#[test]
fn resolve_unknown_model_is_none() {
    let allowed = vec![model("openai", "gpt-4o")];
    assert!(resolve_model(&allowed, "does-not-exist", None).is_none());
    assert!(resolve_model(&allowed, "does-not-exist", Some("openai")).is_none());
}

use crate::ids::{TenantId, UserId};
use secrecy::SecretString;

fn test_kek() -> Arc<RootKek> {
    Arc::new(RootKek::from_secret(&SecretString::from("x".repeat(32))).expect("root kek"))
}

async fn connect() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Some(Db::connect(&url, 4).await.expect("connect"))
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn unseen_session_id_is_auto_provisioned_not_404() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = test_kek();
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let authed = AuthedUser::for_test(tenant, user);
    let fresh = Uuid::new_v4();

    ensure_session_provisioned(&db, &kek, &authed, fresh)
        .await
        .expect("unseen session_id must be auto-provisioned, not 404");

    ensure_session_provisioned(&db, &kek, &authed, fresh)
        .await
        .expect("re-provisioning an existing owned session must succeed");

    let mut scoped = db.scope(&authed).await.unwrap();
    let owned: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(fresh)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .unwrap();
    scoped.rollback().await.unwrap();
    assert_eq!(owned.map(|(id,)| id), Some(fresh));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn replaying_another_users_session_id_still_404s() {
    let Some(db) = connect().await else {
        return;
    };
    let kek = test_kek();
    let tenant = TenantId::new(Uuid::new_v4());
    let user_a = UserId::new(Uuid::new_v4());
    let user_b = UserId::new(Uuid::new_v4());
    let authed_a = AuthedUser::for_test(tenant, user_a);
    let authed_b = AuthedUser::for_test(tenant, user_b);
    let session_id = Uuid::new_v4();

    ensure_session_provisioned(&db, &kek, &authed_a, session_id)
        .await
        .expect("owner provisions session");

    let err = ensure_session_provisioned(&db, &kek, &authed_b, session_id)
        .await
        .expect_err("replaying another user's session_id must 404");
    assert!(
        matches!(err, GatewayError::NotFound),
        "expected NotFound, got {err:?}"
    );

    let mut scoped = db.scope(&authed_a).await.unwrap();
    let owner: Option<(Uuid,)> = sqlx::query_as("SELECT user_id FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .unwrap();
    scoped.rollback().await.unwrap();
    assert_eq!(
        owner.map(|(u,)| u),
        Some(user_a.as_uuid()),
        "session ownership must remain with user A"
    );
}

#[test]
fn agentic_step_is_tool_turn_when_any_tool_calls_present() {
    let call = ToolCall {
        id: "call_1".into(),
        r#type: "function".into(),
        function: ToolCallFunction {
            name: "web_search".into(),
            arguments: "{}".into(),
        },
    };
    assert!(agentic_step_is_tool_turn(
        "tool_calls",
        std::slice::from_ref(&call)
    ));
    assert!(agentic_step_is_tool_turn(
        "tool_use",
        std::slice::from_ref(&call)
    ));
    assert!(
        agentic_step_is_tool_turn("stop", std::slice::from_ref(&call)),
        "providers that omit tool_calls finish_reason must still run tools"
    );
    assert!(!agentic_step_is_tool_turn("tool_calls", &[]));
}

#[test]
fn agentic_finish_skips_text_when_already_streamed() {
    assert!(!should_resend_agentic_text(true, "hello"));
    assert!(should_resend_agentic_text(false, "hello"));
    assert!(!should_resend_agentic_text(false, ""));
}

#[test]
fn agentic_live_stream_suppresses_terminal_sse_until_finish() {
    assert!(!agentic_live_emit_terminal_sse(true));
    assert!(agentic_live_emit_terminal_sse(false));
}

fn trusted_proxies(cidrs: &[&str]) -> TrustedProxies {
    TrustedProxies(
        cidrs
            .iter()
            .map(|c| c.parse().expect("cidr"))
            .collect::<Vec<_>>()
            .into(),
    )
}

fn forwarded_headers(value: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert("x-forwarded-for", value.parse().expect("header"));
    headers
}

fn peer(addr: &str) -> std::net::SocketAddr {
    std::net::SocketAddr::new(addr.parse().expect("peer"), 44321)
}

#[test]
fn a_client_cannot_forge_its_ip_by_prepending_a_forwarded_for_entry() {
    let trusted = trusted_proxies(&["10.0.0.0/8"]);
    let headers = forwarded_headers("203.0.113.5, 198.51.100.9");
    let meta = extract_caller_meta(&headers, peer("10.0.0.7"), &trusted);
    assert_eq!(meta.ip.as_deref(), Some("198.51.100.9"));
}

#[test]
fn the_rightmost_untrusted_hop_is_the_caller_through_a_proxy_chain() {
    let trusted = trusted_proxies(&["10.0.0.0/8", "172.16.0.0/12"]);
    let headers = forwarded_headers("198.51.100.9, 172.16.4.4, 10.0.0.7");
    let meta = extract_caller_meta(&headers, peer("10.0.0.7"), &trusted);
    assert_eq!(meta.ip.as_deref(), Some("198.51.100.9"));
}

#[test]
fn an_untrusted_peer_is_never_allowed_to_set_its_own_forwarded_for() {
    let trusted = trusted_proxies(&["10.0.0.0/8"]);
    let headers = forwarded_headers("203.0.113.5");
    let meta = extract_caller_meta(&headers, peer("198.51.100.9"), &trusted);
    assert_eq!(meta.ip.as_deref(), Some("198.51.100.9"));
}

#[test]
fn a_forwarded_hop_carrying_a_port_still_resolves_to_its_address() {
    let trusted = trusted_proxies(&["10.0.0.0/8"]);
    let headers = forwarded_headers("198.51.100.9:51820, 10.0.0.7");
    let meta = extract_caller_meta(&headers, peer("10.0.0.7"), &trusted);
    assert_eq!(meta.ip.as_deref(), Some("198.51.100.9"));
}

#[test]
fn an_unparseable_forwarded_hop_falls_back_to_the_real_peer() {
    let trusted = trusted_proxies(&["10.0.0.0/8"]);
    let headers = forwarded_headers("not-an-ip, 10.0.0.7");
    let meta = extract_caller_meta(&headers, peer("10.0.0.7"), &trusted);
    assert_eq!(meta.ip.as_deref(), Some("10.0.0.7"));
}

#[test]
fn an_all_trusted_chain_reports_the_outermost_hop() {
    let trusted = trusted_proxies(&["10.0.0.0/8"]);
    let headers = forwarded_headers("10.0.0.3, 10.0.0.7");
    let meta = extract_caller_meta(&headers, peer("10.0.0.7"), &trusted);
    assert_eq!(meta.ip.as_deref(), Some("10.0.0.3"));
}

#[test]
fn ipv6_forwarded_hops_are_matched_against_trusted_ranges() {
    let trusted = trusted_proxies(&["fd00::/8"]);
    let headers = forwarded_headers("2001:db8::1, fd00::7");
    let meta = extract_caller_meta(&headers, peer("fd00::7"), &trusted);
    assert_eq!(meta.ip.as_deref(), Some("2001:db8::1"));
}

#[test]
fn entitlement_resolution_never_silently_disables_content_controls() {
    let prepare = include_str!("prepare.rs");
    let resolution = prepare
        .split("let content_possible =")
        .next()
        .expect("entitlement resolution block");
    assert!(
        !resolution.contains("Err(_) => (false, false, false, false, false)"),
        "a licence lookup failure must not silently clear the data-protection entitlements"
    );
    assert!(
        prepare.contains("license_status_cached("),
        "entitlements must resolve through the shared licence cache"
    );
}

#[test]
fn no_client_can_waive_content_scanning_or_the_advisor() {
    let prepare = include_str!("prepare.rs");
    assert!(
        !prepare.contains("applies_controls"),
        "no control may be narrowed by a client's own declaration about itself"
    );
    assert!(
        prepare.contains(
            "let content_scanning_entitled = data_protection_entitled || secret_scanning_entitled;"
        ),
        "prompt DLP follows the licence alone"
    );
    assert!(
        prepare.contains(
            "crate::entitlement::token_grants_feature(license.entitlement_token.as_ref(), \"advisor\"),"
        ),
        "the advisor follows the licence alone"
    );
}
#[test]
fn license_verdict_allows_active_enterprise_when_entitlement_key_is_unpinned() {
    let license = crate::admin::LicenseStatus {
        enforced: false,
        status: crate::admin::LicenseState::Active,
        licensed: true,
        tier: crate::admin::LicenseTier::Enterprise,
        expires_at: None,
        entitlement_token: None,
        audit_trail: None,
    };
    assert!(
        super::license_verdict(&license).is_ok(),
        "usable Admin licence must pass the shared /v1 licence gate when EGT is unpinned"
    );
}

#[test]
fn license_verdict_forbids_unlicensed_tenant_before_any_handler() {
    let license = crate::admin::LicenseStatus {
        enforced: false,
        status: crate::admin::LicenseState::Expired,
        licensed: false,
        tier: crate::admin::LicenseTier::Enterprise,
        expires_at: None,
        entitlement_token: None,
        audit_trail: None,
    };
    assert!(matches!(
        super::license_verdict(&license),
        Err(crate::error::GatewayError::Forbidden(
            crate::error::ForbiddenReason::License
        ))
    ));
}
