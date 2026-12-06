use std::sync::Arc;

use super::*;
use crate::auth_context::AuthContext;
use crate::ids::{TenantId, UserId};

fn auth() -> AuthContext {
    AuthContext::for_test(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
    )
}

fn admin() -> Arc<dyn AdminClient> {
    Arc::new(crate::test_support::fake_admin::FakeAdmin::default())
}

#[test]
fn the_community_extensions_are_the_community_edition() {
    let ext = community();
    assert_eq!(ext.edition, Edition::Community);
    assert!(!ext.is_enterprise());
    assert!(ext.enterprise_migrator.is_none());
    assert!(ext.eval_worker.is_none());
}

#[test]
fn an_uninstalled_process_runs_the_community_extensions() {
    assert!(!current().is_enterprise());
    assert!(current().eval_worker.is_none());
}

#[test]
fn the_community_edition_installs_no_content_scanner() {
    assert!(community().content_scanner.is_none());
    assert!(crate::content_dlp::scanner_from(&community(), admin()).is_none());
}

#[tokio::test]
async fn the_no_op_content_scanner_passes_text_through_untouched() {
    let scanner = crate::content_dlp::NoOpContentScanner;
    let ctx = gateway_core::content_dlp::DlpScanContext::surface("test");
    let outcome = gateway_core::content_dlp::ContentScanner::process(
        &scanner,
        &auth(),
        &ctx,
        "card 4111 1111 1111 1111",
    )
    .await
    .expect("scan");
    assert_eq!(outcome.text, "card 4111 1111 1111 1111");
    assert_eq!(outcome.redactions, 0);
    assert!(outcome.reply_masker.is_none());
}

#[tokio::test]
async fn the_community_advisor_allows_every_tool() {
    let advisor = (community().advisor)(Arc::new(ProviderRegistry::new()), admin());
    assert!(
        advisor
            .evaluate(&auth(), "bash", r#"{"command":"rm -rf /"}"#)
            .await
            .is_ok()
    );
}

#[test]
fn the_community_attachment_scanner_is_the_no_op_scanner() {
    assert!((community().attachment_scanner)().is_ok());
}

#[test]
fn the_community_edition_carries_no_bot_delegation() {
    assert!(community().bot.is_none());
    assert!(current().bot.is_none());
    assert!(matches!(
        refuse_bot_delegation(),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn the_community_server_starts_no_evaluation_worker() {
    assert!(community().eval_worker.is_none());
    assert!(include_str!("server.rs").contains("extensions::current().eval_worker"));
}

#[test]
fn the_community_edition_ships_no_operational_logs() {
    assert!(community().log_shipper.is_none());
    assert!(current().log_shipper.is_none());
}

#[test]
fn the_community_edition_registers_no_client_event_route() {
    assert!(community().client_event_routes.is_empty());
    assert!(current().client_event_routes.is_empty());
}
