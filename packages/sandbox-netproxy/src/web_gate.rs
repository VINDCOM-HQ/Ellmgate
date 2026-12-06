use crate::audit::{AuditLog, Event};
use crate::config::ProxyConfig;
use crate::web_policy::WebVerdict;
use ellmgate_engine_api::netproxy::{
    NetproxyProto, WebDecision, WebDecisionDetail, WebDecisionReason, WebDecisionRecord,
};
use ellmgate_web_category_pack::{DenialCode, Reason};
use std::io::Write;

const WEB_POLICY_REASON: &str = "web_policy";

pub struct WebGateRequest<'a> {
    pub proto: NetproxyProto,
    pub client_id: u64,
    pub host: &'a str,
    pub port: u16,
    pub deny_log_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Admission {
    Admitted,
    Refused(Option<Reason>),
}

impl Admission {
    pub fn is_admitted(&self) -> bool {
        matches!(self, Self::Admitted)
    }
}

pub async fn web_admits(
    config: &ProxyConfig,
    audit: &AuditLog,
    request: WebGateRequest<'_>,
) -> Admission {
    let Some(policy) = &config.web_policy else {
        return Admission::Admitted;
    };
    let assessment = policy.assess(request.host);
    let reason = assessment.reason;
    let record = decision_record(request.host, reason.as_ref());
    let (decision, admitted) = match assessment.verdict {
        WebVerdict::Allow => return Admission::Admitted,
        WebVerdict::WouldDeny => (WebDecision::ConnectWouldDeny(record.clone()), true),
        WebVerdict::Deny => (
            WebDecision::ConnectDenied(record.clone()),
            request.deny_log_only,
        ),
    };
    let event = Event::new(decision.kind())
        .proto(request.proto)
        .client_id(request.client_id)
        .host(request.host)
        .port(request.port)
        .reason(WEB_POLICY_REASON)
        .detail(record.detail, record.category_id.clone());
    audit.emit(event).await;
    if config.report_decisions {
        report_decision(&decision);
    }
    if admitted {
        Admission::Admitted
    } else {
        Admission::Refused(reason)
    }
}

pub const fn decision_detail(code: DenialCode) -> WebDecisionDetail {
    match code {
        DenialCode::Policy => WebDecisionDetail::Policy,
        DenialCode::Category => WebDecisionDetail::Category,
        DenialCode::ThreatFeed => WebDecisionDetail::ThreatFeed,
        DenialCode::UnrecognisedHost => WebDecisionDetail::UnrecognisedHost,
        DenialCode::CategoriesUnavailable => WebDecisionDetail::CategoriesUnavailable,
        DenialCode::ThreatFeedUnavailable => WebDecisionDetail::ThreatFeedUnavailable,
    }
}

fn decision_record(host: &str, reason: Option<&Reason>) -> WebDecisionRecord {
    WebDecisionRecord {
        host: host.to_string(),
        reason: WebDecisionReason::WebPolicy,
        detail: reason.map(|reason| decision_detail(reason.code())),
        category_id: reason.and_then(Reason::category_id).map(str::to_string),
    }
}

pub fn decision_line(decision: &WebDecision) -> Option<String> {
    serde_json::to_string(decision).ok()
}

fn report_decision(decision: &WebDecision) {
    let Some(line) = decision_line(decision) else {
        return;
    };
    let mut out = std::io::stdout().lock();
    if writeln!(out, "{line}").and_then(|_| out.flush()).is_err() {
        tracing::warn!("web policy decision could not be reported to the parent");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web_policy::WebPolicy;
    use std::sync::Arc;

    fn config(enforcement: &str) -> ProxyConfig {
        let policy = WebPolicy::from_json(
            serde_json::json!({
                "enabled": true,
                "mode": "blocklist",
                "blockedDomains": ["facebook.com"],
                "allowedDomains": [],
                "enforcement": enforcement
            })
            .to_string()
            .as_bytes(),
        )
        .unwrap();
        ProxyConfig::new(Vec::new(), false, 0).with_web_policy(Some(Arc::new(policy)), true)
    }

    fn request(host: &str, deny_log_only: bool) -> WebGateRequest<'_> {
        WebGateRequest {
            proto: NetproxyProto::Http,
            client_id: 1,
            host,
            port: 443,
            deny_log_only,
        }
    }

    #[test]
    fn decision_lines_use_the_audit_vocabulary_and_carry_only_the_host() {
        let denied: serde_json::Value = serde_json::from_str(
            &decision_line(&WebDecision::ConnectDenied(decision_record(
                "facebook.com",
                Some(&Reason::CustomDomain),
            )))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            denied,
            serde_json::json!({ "event": "connect_denied", "host": "facebook.com", "reason": "web_policy", "detail": "policy" })
        );
        let observed = decision_line(&WebDecision::ConnectWouldDeny(decision_record(
            "reddit.com",
            None,
        )))
        .unwrap();
        assert!(observed.contains("\"event\":\"connect_would_deny\""));
        assert!(!observed.contains('\n'));
    }

    #[tokio::test]
    async fn the_gate_admits_passes_and_observations_and_refuses_enforced_denials() {
        let audit = crate::test_util::audit_noop().await;
        let enforce = config("enforce");
        assert!(web_admits(&enforce, &audit, request("docs.rs", false))
            .await
            .is_admitted());
        assert_eq!(
            web_admits(&enforce, &audit, request("www.facebook.com", false)).await,
            Admission::Refused(Some(Reason::CustomDomain))
        );
        assert!(
            web_admits(&enforce, &audit, request("www.facebook.com", true))
                .await
                .is_admitted()
        );
        let observe = config("observe");
        assert!(web_admits(&observe, &audit, request("facebook.com", false))
            .await
            .is_admitted());
        let without_policy = ProxyConfig::new(Vec::new(), false, 0);
        assert!(
            web_admits(&without_policy, &audit, request("facebook.com", false))
                .await
                .is_admitted()
        );
    }
}
