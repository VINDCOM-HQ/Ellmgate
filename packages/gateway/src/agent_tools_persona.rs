use std::sync::Arc;

use tracing::warn;

use crate::managed_tool_policy::PolicyGate;
use crate::persona_tool_rules::{PersonaToolRules, ToolVerdict};
use crate::tool_approval::ApprovalRequired;
use crate::tool_approval::audit::{ApprovalAuditSink, AuditEntry, AuditedOutcome};
use crate::tool_approval::gate::{Answer, ApprovalAsk, ApprovalChannel, TurnApprovals};

pub(crate) const MANAGED_TOOL_SERVER: &str = "Ellmgate";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PersonaCall<'a> {
    pub wire_name: &'a str,
    pub arguments: &'a str,
    pub server_name: &'a str,
    pub session_offer: bool,
    pub decided_by: &'a str,
}

impl<'a> PersonaCall<'a> {
    #[must_use]
    pub(crate) const fn managed(wire_name: &'a str, arguments: &'a str) -> Self {
        Self {
            wire_name,
            arguments,
            server_name: MANAGED_TOOL_SERVER,
            session_offer: true,
            decided_by: "",
        }
    }

    #[must_use]
    pub(crate) const fn decided_by(self, decided_by: &'a str) -> Self {
        Self { decided_by, ..self }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PersonaGate {
    Proceed,
    Ask { session_approval: bool },
}

pub(crate) fn persona_gate(
    rules: Option<&PersonaToolRules>,
    wire_name: &str,
    arguments: &str,
) -> anyhow::Result<PersonaGate> {
    match rules.map_or(ToolVerdict::Allow, |rules| {
        rules.verdict(wire_name, arguments)
    }) {
        ToolVerdict::Allow => Ok(PersonaGate::Proceed),
        ToolVerdict::Ask { session_approval } => Ok(PersonaGate::Ask { session_approval }),
        ToolVerdict::Deny => {
            warn!(
                tool = %wire_name,
                "tool call refused: the persona's permissions deny this tool"
            );
            Err(anyhow::anyhow!("{}", persona_denied_message(wire_name)))
        }
    }
}

const fn combined_ask(policy: PolicyGate, persona: PersonaGate) -> Option<bool> {
    match (policy, persona) {
        (PolicyGate::Proceed, PersonaGate::Proceed) => None,
        (PolicyGate::Ask { session_approval }, PersonaGate::Proceed)
        | (PolicyGate::Proceed, PersonaGate::Ask { session_approval }) => Some(session_approval),
        (
            PolicyGate::Ask {
                session_approval: policy_session,
            },
            PersonaGate::Ask {
                session_approval: persona_session,
            },
        ) => Some(policy_session && persona_session),
    }
}

pub(crate) const REJECTED_MESSAGE: &str =
    "The user rejected permission to use this specific tool call.";

pub(crate) fn unapproved_message(answer: Answer, wire_name: &str) -> String {
    match answer {
        Answer::TimedOut => {
            format!("The {wire_name} tool call was not approved in time, so it did not run.")
        }
        Answer::Unavailable => format!(
            "Approval for the {wire_name} tool call could not be requested, so it did not run."
        ),
        Answer::Unaudited => format!(
            "The approval for the {wire_name} tool call could not be recorded in the audit trail, so it did not run."
        ),
        _ => REJECTED_MESSAGE.to_string(),
    }
}

pub(crate) fn persona_denied_message(wire_name: &str) -> String {
    format!("The {wire_name} tool is denied by this agent's permissions.")
}

#[derive(Default)]
pub(crate) struct PersonaApproval {
    pub(crate) rules: Option<PersonaToolRules>,
    pub(crate) approvals: Option<Arc<TurnApprovals>>,
    pub(crate) audit: Option<Arc<dyn ApprovalAuditSink>>,
}

impl PersonaApproval {
    #[cfg(test)]
    pub(crate) async fn authorise(
        &self,
        call: PersonaCall<'_>,
        channel: Option<&dyn ApprovalChannel>,
    ) -> anyhow::Result<()> {
        self.authorise_with(call, PolicyGate::Proceed, channel)
            .await
    }

    pub(crate) async fn authorise_with(
        &self,
        call: PersonaCall<'_>,
        policy: PolicyGate,
        channel: Option<&dyn ApprovalChannel>,
    ) -> anyhow::Result<()> {
        let persona = persona_gate(self.rules.as_ref(), call.wire_name, call.arguments)?;
        let Some(session_approval) = combined_ask(policy, persona) else {
            return Ok(());
        };
        self.ask_person(
            ApprovalAsk {
                wire_name: call.wire_name,
                server_name: call.server_name,
                arguments: call.arguments,
                session_approval: session_approval && call.session_offer,
                decided_by: call.decided_by,
            },
            channel,
        )
        .await
    }

    async fn ask_person(
        &self,
        ask: ApprovalAsk<'_>,
        channel: Option<&dyn ApprovalChannel>,
    ) -> anyhow::Result<()> {
        let (Some(approvals), Some(channel)) = (self.approvals.as_ref(), channel) else {
            if let Some(audit) = self.audit.as_ref() {
                audit
                    .record(AuditEntry {
                        approval_id: uuid::Uuid::new_v4(),
                        outcome: AuditedOutcome::Unavailable,
                        tool_name: ask.wire_name.to_string(),
                        server_name: ask.server_name.to_string(),
                        policy: None,
                    })
                    .await;
            }
            warn!(
                tool = %ask.wire_name,
                "tool call refused: the persona asks for approval and this caller cannot be asked"
            );
            return Err(anyhow::Error::new(ApprovalRequired));
        };
        let answer = approvals.ask(ask, channel).await;
        if answer.allows() {
            return Ok(());
        }
        tracing::info!(
            tool = %ask.wire_name,
            answer = ?answer,
            "tool call refused: the person did not approve it"
        );
        Err(anyhow::anyhow!(
            "{}",
            unapproved_message(answer, ask.wire_name)
        ))
    }
}

#[cfg(test)]
#[path = "agent_tools_persona_approval_tests.rs"]
mod tests;
