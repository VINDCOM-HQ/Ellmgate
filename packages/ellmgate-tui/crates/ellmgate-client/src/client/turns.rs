use anyhow::Result;
use base64::Engine as _;
use ellmgate_eid::EidKind;
use ellmgate_engine_api::ModelRef;
use ellmgate_engine_api::approval::{
    ApprovalDecision, ApprovalDecisionKind, QuestionPrompt, QuestionResponse,
};
use ellmgate_engine_api::message::{
    AttachmentBlockInput, MessageBlockInput, SendMessageRequest, TextBlockInput, TurnAccepted,
};
use ellmgate_engine_api::session::{
    RunShellCommandRequest, RunSlashCommandRequest, SteerTurnRequest, SteerTurnResult,
};

use super::call::{accept, decode};
use super::{Client, segment};

pub struct TurnRequest<'a> {
    pub text: &'a str,
    pub model: Option<(&'a str, &'a str)>,
    pub agent: Option<&'a str>,
    pub variant: Option<&'a str>,
    pub mentions: &'a [String],
}

fn inline_media_type(name: &str) -> Option<&'static str> {
    let lower = name.to_lowercase();
    let path = lower.split(['?', '#']).next().unwrap_or(&lower);
    if path.ends_with(".png") {
        Some("image/png")
    } else if path.ends_with(".jpg") || path.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if path.ends_with(".gif") {
        Some("image/gif")
    } else if path.ends_with(".webp") {
        Some("image/webp")
    } else if path.ends_with(".pdf") {
        Some("application/pdf")
    } else {
        None
    }
}

fn split_line_range(name: &str) -> (String, Option<(u32, u32)>) {
    if let Some(index) = name.find('#') {
        let (path, suffix) = name.split_at(index);
        let spec = &suffix[1..];
        let (start, end) = match spec.split_once('-') {
            Some((start, end)) => (start.parse().ok(), end.parse().ok()),
            None => (spec.parse().ok(), spec.parse().ok()),
        };
        if let (Some(start), Some(end)) = (start, end) {
            return (path.to_string(), Some((start, end)));
        }
    }
    (name.to_string(), None)
}

fn model_ref(model: Option<(&str, &str)>) -> Option<ModelRef> {
    model.map(|(provider_id, model_id)| ModelRef {
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
    })
}

fn session_path(session_id: &str, rest: &str) -> String {
    format!("/sessions/{}{rest}", segment(session_id))
}

impl Client {
    fn resolve_path(&self, name: &str) -> String {
        if let Some(rest) = name.strip_prefix("~/") {
            match std::env::var("HOME") {
                Ok(home) => format!("{}/{rest}", home.trim_end_matches('/')),
                Err(_) => name.to_string(),
            }
        } else if name.starts_with('/') {
            name.to_string()
        } else {
            let base = self.workspace().map(str::to_string).or_else(|| {
                std::env::current_dir()
                    .ok()
                    .map(|dir| dir.to_string_lossy().to_string())
            });
            match base {
                Some(base) => format!("{}/{name}", base.trim_end_matches('/')),
                None => name.to_string(),
            }
        }
    }

    fn mention_url(&self, name: &str) -> String {
        let (name, range) = split_line_range(name);
        let absolute = self.resolve_path(&name);
        match range {
            Some((start, end)) => format!("file://{absolute}?start={start}&end={end}"),
            None => format!("file://{absolute}"),
        }
    }

    pub(crate) fn attachment(&self, name: &str) -> AttachmentBlockInput {
        if let Some(media_type) = inline_media_type(name)
            && let Ok(bytes) = std::fs::read(self.resolve_path(name))
        {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return AttachmentBlockInput {
                id: None,
                media_type: media_type.to_string(),
                file_name: Some(name.rsplit('/').next().unwrap_or(name).to_string()),
                url: format!("data:{media_type};base64,{encoded}"),
                origin: None,
            };
        }
        AttachmentBlockInput {
            id: None,
            media_type: String::from("text/plain"),
            file_name: Some(name.to_string()),
            url: self.mention_url(name),
            origin: None,
        }
    }

    pub(crate) fn turn_body(&self, request: &TurnRequest<'_>) -> SendMessageRequest {
        let text = MessageBlockInput::Text(TextBlockInput {
            id: None,
            text: request.text.to_string(),
            synthetic: None,
            ignored: None,
        });
        let attachments = request
            .mentions
            .iter()
            .map(|name| MessageBlockInput::Attachment(self.attachment(name)));
        SendMessageRequest {
            message_id: Some(ellmgate_eid::mint_string(EidKind::Message)),
            model: model_ref(request.model),
            agent: request.agent.map(str::to_string),
            no_reply: None,
            system_prompt: None,
            variant: request.variant.map(str::to_string),
            blocks: std::iter::once(text).chain(attachments).collect(),
        }
    }

    pub async fn start_turn(
        &self,
        session_id: &str,
        request: &TurnRequest<'_>,
    ) -> Result<TurnAccepted> {
        decode(
            self.request(reqwest::Method::POST, &session_path(session_id, "/turns"))
                .json(&self.turn_body(request))
                .idempotent(),
            "startTurn",
        )
        .await
    }

    pub async fn steer(
        &self,
        session_id: &str,
        text: &str,
        model: Option<(&str, &str)>,
        agent: Option<&str>,
        variant: Option<&str>,
    ) -> Result<SteerTurnResult> {
        let body = SteerTurnRequest {
            text: text.to_string(),
            model: model_ref(model),
            agent: agent.map(str::to_string),
            variant: variant.map(str::to_string),
        };
        decode(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/turns/current/steering"),
            )
            .json(&body),
            "steerTurn",
        )
        .await
    }

    pub async fn run_command(
        &self,
        session_id: &str,
        command: &str,
        arguments: &str,
        mentions: &[String],
    ) -> Result<()> {
        let attachments: Vec<AttachmentBlockInput> =
            mentions.iter().map(|name| self.attachment(name)).collect();
        let body = RunSlashCommandRequest {
            message_id: None,
            invocation_block_id: None,
            agent: None,
            model: None,
            command_name: command.to_string(),
            arguments: arguments.to_string(),
            variant: None,
            attachments: (!attachments.is_empty()).then_some(attachments),
        };
        accept(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/commands"),
            )
            .json(&body)
            .idempotent(),
            "runSlashCommand",
        )
        .await
    }

    pub async fn session_shell(
        &self,
        session_id: &str,
        command: &str,
        model: Option<(&str, &str)>,
        agent: &str,
    ) -> Result<()> {
        let body = RunShellCommandRequest {
            agent: agent.to_string(),
            model: model_ref(model),
            command: command.to_string(),
        };
        accept(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/shell-commands"),
            )
            .json(&body)
            .idempotent(),
            "runShellCommand",
        )
        .await
    }

    pub async fn decide_approval(
        &self,
        approval_id: &str,
        decision: ApprovalDecisionKind,
        message: Option<&str>,
    ) -> Result<()> {
        let body = ApprovalDecision {
            decision,
            message: message.map(str::to_string),
            automated: None,
        };
        accept(
            self.request(
                reqwest::Method::POST,
                &format!("/approvals/{}/decision", segment(approval_id)),
            )
            .json(&body),
            "decideApproval",
        )
        .await
    }

    pub async fn list_questions(&self) -> Result<Vec<QuestionPrompt>> {
        decode(self.get("/questions"), "listQuestions").await
    }

    pub async fn answer_question(&self, question_id: &str, answers: &[Vec<String>]) -> Result<()> {
        let body = QuestionResponse {
            answers: answers.to_vec(),
        };
        accept(
            self.request(
                reqwest::Method::POST,
                &format!("/questions/{}/answer", segment(question_id)),
            )
            .json(&body),
            "answerQuestion",
        )
        .await
    }

    pub async fn dismiss_question(&self, question_id: &str) -> Result<()> {
        accept(
            self.request(
                reqwest::Method::POST,
                &format!("/questions/{}/dismissal", segment(question_id)),
            ),
            "dismissQuestion",
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_line_range_parses_ranges_and_single_lines() {
        assert_eq!(
            split_line_range("src/main.rs#10-20"),
            ("src/main.rs".to_string(), Some((10, 20)))
        );
        assert_eq!(
            split_line_range("src/main.rs#12"),
            ("src/main.rs".to_string(), Some((12, 12)))
        );
        assert_eq!(
            split_line_range("src/main.rs"),
            ("src/main.rs".to_string(), None)
        );
        assert_eq!(split_line_range("a#b"), ("a#b".to_string(), None));
    }

    #[test]
    fn inline_media_type_detects_images_and_pdf_files() {
        assert_eq!(inline_media_type("shot.PNG"), Some("image/png"));
        assert_eq!(inline_media_type("a/b.jpeg"), Some("image/jpeg"));
        assert_eq!(inline_media_type("clip.webp"), Some("image/webp"));
        assert_eq!(
            inline_media_type("docs/Report.PDF"),
            Some("application/pdf")
        );
        assert_eq!(inline_media_type("notes.txt"), None);
    }

    #[test]
    fn a_mentioned_pdf_is_sent_inline_for_the_gateway_like_an_image() {
        use base64::Engine as _;
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-tui-pdf-mention-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or_default()
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(dir.join("report.pdf"), b"%PDF-1.4 tui").expect("pdf");
        let client =
            Client::new("http://127.0.0.1:1").with_workspace(dir.to_string_lossy().to_string());
        let block = client.attachment("report.pdf");
        assert_eq!(block.media_type, "application/pdf");
        assert_eq!(block.file_name.as_deref(), Some("report.pdf"));
        assert_eq!(
            block.url,
            format!(
                "data:application/pdf;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(b"%PDF-1.4 tui")
            )
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_turn_carries_a_text_block_then_one_attachment_per_mention() {
        let client = Client::new("http://127.0.0.1:1").with_workspace("/home/dev/atlas");
        let mentions = vec![String::from("src/auth.ts#3-9")];
        let body = client.turn_body(&TurnRequest {
            text: "Fix it",
            model: Some(("anthropic", "claude-sonnet")),
            agent: Some("build"),
            variant: None,
            mentions: &mentions,
        });
        let message_id = body.message_id.clone().expect("client id");
        assert!(ellmgate_eid::is_eid(&message_id, EidKind::Message));
        let wire = serde_json::to_value(&body).expect("json");
        assert_eq!(
            wire["blocks"][0],
            serde_json::json!({"type":"text","text":"Fix it"})
        );
        assert_eq!(wire["blocks"][1]["type"], "attachment");
        assert_eq!(
            wire["blocks"][1]["url"],
            "file:///home/dev/atlas/src/auth.ts?start=3&end=9"
        );
        assert_eq!(wire["model"]["providerId"], "anthropic");
        assert_eq!(wire["agent"], "build");
    }
}
