use ellmgate_engine_api::approval::{ApprovalRequest, QuestionPrompt};
use ellmgate_engine_api::harness::{
    HarnessCheckLabel, HarnessCheckSubAgentLabel, HarnessTriggerEvent,
};
use ellmgate_engine_api::improvement::ProbeLabel;

use crate::untrusted_text::plain_text;

const NAME_LIMIT: usize = 40;

pub fn event_phrase(event: HarnessTriggerEvent) -> &'static str {
    match event {
        HarnessTriggerEvent::FileChanged => "after a file changed",
        HarnessTriggerEvent::SubagentFinished => "after a sub-agent finished",
        HarnessTriggerEvent::CheckFailed => "after a check failed",
        HarnessTriggerEvent::BeforeFinish => "before finishing",
    }
}

pub fn safe_name(raw: &str) -> Option<String> {
    plain_text(&raw.replace('`', "'"), NAME_LIMIT)
}

pub fn attempt_name(index: u32) -> String {
    if index == 0 {
        String::from("base attempt")
    } else {
        format!("attempt {index}")
    }
}

pub fn probe_label(probe: &ProbeLabel) -> String {
    format!("Improvement {}", attempt_name(probe.index))
}

fn check_label(check: &HarnessCheckLabel) -> Option<String> {
    let name = safe_name(&check.script)?;
    Some(format!(
        "Harness check `{name}` {}",
        event_phrase(check.event)
    ))
}

fn reviewer_label(check: &HarnessCheckSubAgentLabel) -> Option<String> {
    let name = safe_name(&check.persona)?;
    Some(format!(
        "Sub-agent `{name}` started by a harness check {}",
        event_phrase(check.event)
    ))
}

pub struct RequestOrigin<'a> {
    pub agent: Option<&'a str>,
    pub probe: Option<&'a ProbeLabel>,
    pub harness_check: Option<&'a HarnessCheckLabel>,
    pub harness_check_sub_agent: Option<&'a HarnessCheckSubAgentLabel>,
}

impl<'a> RequestOrigin<'a> {
    pub fn of_approval(request: &'a ApprovalRequest) -> Self {
        Self {
            agent: request.agent.as_deref(),
            probe: request.probe.as_ref(),
            harness_check: request.harness_check.as_ref(),
            harness_check_sub_agent: request.harness_check_sub_agent.as_ref(),
        }
    }

    pub fn of_question(prompt: &'a QuestionPrompt) -> Self {
        Self {
            agent: prompt.agent.as_deref(),
            probe: prompt.probe.as_ref(),
            harness_check: prompt.harness_check.as_ref(),
            harness_check_sub_agent: prompt.harness_check_sub_agent.as_ref(),
        }
    }

    pub fn labels(&self) -> Vec<String> {
        let reviewer = self.harness_check_sub_agent.and_then(reviewer_label);
        let asked_by = if reviewer.is_some() {
            None
        } else {
            crate::question::asked_by(self.agent)
        };
        [
            self.harness_check.and_then(check_label),
            reviewer,
            self.probe.map(probe_label),
            asked_by,
        ]
        .into_iter()
        .flatten()
        .collect()
    }
}
