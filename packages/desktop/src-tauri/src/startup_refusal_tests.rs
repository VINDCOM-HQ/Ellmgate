use super::*;

#[test]
fn the_webview_probe_uses_only_the_system_bubblewrap() {
    assert_eq!(webview_bwrap(|_| true), Some(SYSTEM_BWRAP));
    assert_eq!(
        webview_bwrap(|path| path == SYSTEM_BWRAP),
        Some(SYSTEM_BWRAP)
    );
    assert_eq!(webview_bwrap(|path| path != SYSTEM_BWRAP), None);
    assert_eq!(webview_bwrap(|_| false), None);
}

#[test]
fn the_sandbox_message_names_the_cause_and_the_host_setting_but_no_command() {
    let refusal = Refusal::WebviewSandbox(Cause::UsernsDisabled);
    let message = refusal.message();
    assert!(message.contains("user.max_user_namespaces is 0"));
    assert!(message.contains("linux_sandbox_unavailable: userns_disabled"));
    assert!(message.contains("administrator"));
    assert!(!message.contains("sysctl"));
    assert!(!refusal.stops_the_engine());
}

#[test]
fn the_sandbox_refusal_is_reported_as_a_policy_violation_reason() {
    for cause in Cause::ALL {
        let reason = Refusal::WebviewSandbox(cause)
            .audit_reason()
            .unwrap_or_default();
        assert!(reason.starts_with("webview_sandbox_unavailable_"));
        assert!(
            ellmgate_engine_api::client_audit::ClientAuditReason::parse(&reason).is_ok(),
            "{reason}"
        );
    }
}

#[test]
fn a_missing_account_layout_stops_the_app_with_its_reason_and_no_audit() {
    let refusal = Refusal::UserLayout(String::from(
        ellmgate_local_storage::layout::USER_LAYOUT_UNAVAILABLE,
    ));
    assert!(refusal.stops_the_engine());
    assert!(refusal.message().contains("refuses to start"));
    assert_eq!(refusal.audit_reason(), None);
}

#[test]
fn a_bypassed_sandbox_keeps_the_engine_but_blocks_the_web_view() {
    for bypass in Bypass::ALL {
        let refusal = Refusal::WebviewSandboxBypassed(bypass);
        let message = refusal.message();
        assert!(message.contains(&format!("linux_sandbox_unavailable: {}", bypass.code())));
        assert!(message.contains(bypass.host_setting()));
        assert!(message.contains(bypass.advice()));
        assert!(!message.contains("sysctl"));
        assert!(!refusal.stops_the_engine());
        assert!(refusal.blocks_the_webview());
        assert_eq!(
            refusal.audit_reason(),
            Some(format!("webview_sandbox_unavailable_{}", bypass.code()))
        );
    }
}

#[test]
fn every_webview_sandbox_refusal_blocks_the_web_view() {
    for cause in Cause::ALL {
        assert!(Refusal::WebviewSandbox(cause).blocks_the_webview());
    }
    let layout = Refusal::UserLayout(String::from("no layout"));
    assert!(!layout.blocks_the_webview());
}

#[cfg(not(target_os = "linux"))]
#[test]
fn only_linux_probes_the_webview_sandbox() {
    assert_eq!(webview_sandbox_refusal(), None);
}
