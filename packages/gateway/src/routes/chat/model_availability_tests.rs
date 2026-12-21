use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use uuid::Uuid;

use super::model_availability::{
    RefusalContext, RequestedModel, entitled_model_or_refuse_with, recorded_requested_model,
    resolve_entitled_model,
};
use super::request_log::RequestLogSurface;
use super::{CallerMeta, audit_deny};
use crate::admin::{AdminClient, AuditEvent, AuditOutcome, ModelInfo, RequestLogRecord};
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::providers::ProviderRegistry;
use crate::routes::compat::WireMode;
use crate::scripted_provider::ScriptedProvider;
use crate::web::test_admin::CountingAdmin;

const UNENTITLED_MODEL: &str = "secret-unentitled-model-7b";
const UNCONFIGURED_PROVIDER: &str = "hidden-provider";

fn authed() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn entitled() -> Vec<ModelInfo> {
    vec![ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    }]
}

fn admin_serving_entitled() -> Arc<CountingAdmin> {
    let admin = Arc::new(CountingAdmin::serving(None));
    admin.serve_allowed_models(Some(entitled()));
    admin
}

fn providers() -> ProviderRegistry {
    let mut registry = ProviderRegistry::new();
    registry.insert(
        "openai",
        Arc::new(ScriptedProvider::with_scripts(Vec::new())),
    );
    registry
}

fn caller() -> CallerMeta {
    CallerMeta {
        include_assistant_message_id: false,
        ip: Some("203.0.113.9".into()),
        user_agent: Some("model-availability-test".into()),
        trace: None,
    }
}

struct Fixture {
    counting: Arc<CountingAdmin>,
    admin: Arc<dyn AdminClient>,
    authed: AuthContext,
    providers: ProviderRegistry,
    caller: CallerMeta,
    request_id: Uuid,
    session_id: Uuid,
}

impl Fixture {
    fn new() -> Self {
        let counting = admin_serving_entitled();
        let admin: Arc<dyn AdminClient> = counting.clone();
        Self {
            counting,
            admin,
            authed: authed(),
            providers: providers(),
            caller: caller(),
            request_id: Uuid::now_v7(),
            session_id: Uuid::new_v4(),
        }
    }

    fn context(&self, surface: RequestLogSurface) -> RefusalContext<'_> {
        RefusalContext {
            admin: &self.admin,
            authed: &self.authed,
            providers: &self.providers,
            caller: &self.caller,
            request_id: self.request_id,
            session_id: Some(self.session_id),
            surface,
            started: Instant::now(),
            wire_user_hash: None,
        }
    }

    async fn refuse(&self, surface: RequestLogSurface, requested: &RequestedModel<'_>) {
        let outcome = entitled_model_or_refuse_with(&self.context(surface), requested, true).await;
        assert!(matches!(outcome, Err(GatewayError::ModelNotAvailable)));
    }

    async fn rows_and_audits(&self) -> (Vec<RequestLogRecord>, Vec<AuditEvent>) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        loop {
            let rows = self.counting.request_logs.lock().expect("rows").clone();
            let audits = self.counting.audits.lock().expect("audits").clone();
            if (!rows.is_empty() && !audits.is_empty()) || tokio::time::Instant::now() >= deadline {
                return (rows, audits);
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

fn unentitled() -> RequestedModel<'static> {
    RequestedModel {
        model: UNENTITLED_MODEL,
        provider_id: Some("openai"),
    }
}

#[tokio::test]
async fn an_entitled_model_name_under_another_provider_is_still_not_available() {
    let admin = admin_serving_entitled();
    let outcome = resolve_entitled_model(admin.as_ref(), &authed(), "gpt-4o", Some("azure")).await;
    assert!(matches!(outcome, Err(GatewayError::ModelNotAvailable)));
}

#[tokio::test]
async fn an_entitled_model_resolves() {
    let admin = admin_serving_entitled();
    let selected = resolve_entitled_model(admin.as_ref(), &authed(), "gpt-4o", None)
        .await
        .expect("entitled model resolves");
    assert_eq!(selected.provider_id, "openai");
    assert_eq!(selected.model_id, "gpt-4o");
}

#[tokio::test]
async fn an_unreachable_model_list_is_neither_refused_nor_recorded() {
    let fixture = Fixture::new();
    fixture.counting.serve_allowed_models(None);
    let outcome = entitled_model_or_refuse_with(
        &fixture.context(RequestLogSurface::NativeChat),
        &unentitled(),
        true,
    )
    .await;
    assert!(outcome.is_err());
    assert!(!matches!(outcome, Err(GatewayError::ModelNotAvailable)));
    tokio::task::yield_now().await;
    assert!(
        fixture
            .counting
            .request_logs
            .lock()
            .expect("rows")
            .is_empty()
    );
    assert!(fixture.counting.audits.lock().expect("audits").is_empty());
}

#[tokio::test]
async fn an_entitled_model_passes_without_any_row_or_audit_event() {
    let fixture = Fixture::new();
    let selected = entitled_model_or_refuse_with(
        &fixture.context(RequestLogSurface::ChatStream),
        &RequestedModel {
            model: "gpt-4o",
            provider_id: Some("openai"),
        },
        true,
    )
    .await
    .expect("entitled");
    assert_eq!(selected.model_id, "gpt-4o");
    tokio::task::yield_now().await;
    assert!(
        fixture
            .counting
            .request_logs
            .lock()
            .expect("rows")
            .is_empty()
    );
    assert!(fixture.counting.audits.lock().expect("audits").is_empty());
}

#[tokio::test]
async fn the_turn_policy_never_resolves_models_itself() {
    let counting = admin_serving_entitled();
    let admin: Arc<dyn AdminClient> = counting.clone();
    let selected = ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    };
    let outcome = super::evaluate_turn_policy(&admin, &authed(), None, selected).await;
    assert!(outcome.is_err(), "the counting admin serves no quota");
    assert_eq!(counting.allowed_calls.load(Ordering::SeqCst), 0);
    assert_eq!(counting.policy_evaluations.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_refusal_writes_one_policy_denied_row_and_one_policy_denied_audit_event() {
    for surface in RequestLogSurface::ALL {
        let fixture = Fixture::new();
        fixture.refuse(surface, &unentitled()).await;
        let (rows, audits) = fixture.rows_and_audits().await;
        assert_eq!(rows.len(), 1, "{surface:?}");
        assert_eq!(audits.len(), 1, "{surface:?}");
        let row = &rows[0];
        assert_eq!(row.source_surface, surface.as_str());
        assert_eq!(row.outcome, "policy_denied");
        assert_eq!(row.error_class, "entitlement");
        assert_eq!(row.error_code.as_deref(), Some("model_not_available"));
        assert_eq!(row.request_id, fixture.request_id);
        assert!(row.latency_ms.is_some());
        assert_eq!(row.input_tokens, None);
        assert_eq!(row.output_tokens, None);
        let audit = &audits[0];
        assert!(matches!(audit.outcome, AuditOutcome::PolicyDenied));
        assert_eq!(audit.request_id, fixture.request_id);
        assert_eq!(audit.session_id, Some(fixture.session_id.to_string()));
        assert_eq!(audit.model_id, row.model);
        assert_eq!(audit.provider_id, row.provider);
        assert_eq!(audit.model_id, UNENTITLED_MODEL);
        assert_eq!(audit.provider_id, "openai");
    }
}

#[tokio::test]
async fn an_unconfigured_provider_and_an_unsafe_model_are_recorded_as_unknown() {
    let fixture = Fixture::new();
    let spoofed = format!("=HYPERLINK(\"x\")\r\n{}", "m".repeat(300));
    fixture
        .refuse(
            RequestLogSurface::Embeddings,
            &RequestedModel {
                model: &spoofed,
                provider_id: Some(UNCONFIGURED_PROVIDER),
            },
        )
        .await;
    let (rows, audits) = fixture.rows_and_audits().await;
    assert_eq!(rows[0].model, "unknown");
    assert_eq!(rows[0].provider, "unknown");
    assert_eq!(audits[0].model_id, "unknown");
    assert_eq!(audits[0].provider_id, "unknown");
}

#[test]
fn recorded_requested_model_keeps_real_identifiers() {
    let recorded = recorded_requested_model(
        &RequestedModel {
            model: "models/gemini-1.5-pro",
            provider_id: Some("openai"),
        },
        &providers(),
    );
    assert_eq!(recorded.model_id, "models/gemini-1.5-pro");
    assert_eq!(recorded.provider_id, "openai");
}

#[tokio::test]
async fn audit_deny_sanitises_every_caller_supplied_label() {
    let counting = Arc::new(CountingAdmin::serving(None));
    let admin: Arc<dyn AdminClient> = counting.clone();
    let oversized = format!("{}\ninjected", "m".repeat(300));
    audit_deny(
        &admin,
        &authed(),
        crate::routes::chat::DeniedTurn {
            session_id: None,
            request_id: Uuid::now_v7(),
            model_id: &oversized,
            provider_id: "evil\r\nprovider",
            outcome: AuditOutcome::QuotaExceeded,
        },
        &caller(),
        Instant::now(),
        None,
    )
    .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    let audits = loop {
        let audits = counting.audits.lock().expect("audits").clone();
        if !audits.is_empty() || tokio::time::Instant::now() >= deadline {
            break audits;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    };
    assert_eq!(audits.len(), 1);
    assert_eq!(audits[0].model_id, "unknown");
    assert_eq!(audits[0].provider_id, "unknown");
    assert!(audits[0].model_id.len() <= 255);
}

#[test]
fn only_the_native_wire_uses_the_house_error_family() {
    use gateway_core::error_family::ErrorFamily;
    assert_eq!(WireMode::Native.error_family(), ErrorFamily::House);
    assert_eq!(WireMode::OpenAi.error_family(), ErrorFamily::OpenAi);
    assert_eq!(WireMode::Responses.error_family(), ErrorFamily::OpenAi);
}

#[test]
fn the_generic_model_not_available_bad_request_is_gone() {
    for source in [
        include_str!("mod.rs"),
        include_str!("prepare.rs"),
        include_str!("handlers.rs"),
        include_str!("../embeddings.rs"),
        include_str!("../sessions.rs"),
    ] {
        assert!(!source.contains("\"model not available\""));
    }
}
