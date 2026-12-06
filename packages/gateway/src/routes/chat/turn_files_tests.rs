use std::sync::Arc;

use async_trait::async_trait;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use ellmgate_gateway_api::turn::{TurnAttachment, TurnMessage, TurnRequest, TurnRole};
use gateway_core::service_refusal::ServiceRefusal;

use super::*;
use crate::attachment_hygiene::{AttachmentScanner, NoOpScanner};
use crate::routes::chat::turn_history::LoadedHistory;
use crate::routes::chat::turn_request::turn_body;

const PNG_ONE: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_TWO: &str = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGPQyr+tlX+bAUIBACX6BdEduci0AAAAAElFTkSuQmCC";
const PDF: &str = "JVBERi0xLjQKJSBjb25mb3JtYW5jZQolJUVPRgo=";

const INFECTED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::UNPROCESSABLE_ENTITY,
    "attachment_infected",
    "The attachment scanner rejected this attachment.",
);

struct RejectingScanner;

#[async_trait]
impl AttachmentScanner for RejectingScanner {
    async fn scan(&self, _mime: &str, _data: &[u8]) -> Result<()> {
        Err(GatewayError::Refused(INFECTED))
    }
}

fn file(name: &str, mime: &str, data: &str) -> TurnAttachment {
    TurnAttachment {
        filename: name.to_string(),
        mime_type: mime.to_string(),
        data_base64: data.to_string(),
    }
}

fn image(name: &str, data: &str) -> TurnAttachment {
    file(name, "image/png", data)
}

fn text_file(name: &str, text: &str) -> TurnAttachment {
    use base64::Engine as _;
    file(
        name,
        "text/markdown",
        &base64::engine::general_purpose::STANDARD.encode(text),
    )
}

fn user(text: &str, attachments: Vec<TurnAttachment>) -> TurnMessage {
    TurnMessage {
        role: TurnRole::User,
        content: Some(text.to_string()),
        tool_calls: None,
        tool_call_id: None,
        attachments,
    }
}

fn assistant(text: &str) -> TurnMessage {
    TurnMessage {
        role: TurnRole::Assistant,
        content: Some(text.to_string()),
        tool_calls: None,
        tool_call_id: None,
        attachments: Vec::new(),
    }
}

fn body(messages: Vec<TurnMessage>) -> ChatCompletionBody {
    turn_body(
        Uuid::nil(),
        TurnRequest::new("conformance-primary", messages),
    )
}

fn history(body: &ChatCompletionBody) -> LoadedHistory {
    LoadedHistory::from_client(
        body.messages
            .iter()
            .map(|message| {
                ChatMessage::text(
                    parse_role(&message.role).unwrap_or(MessageRole::User),
                    message.content.clone().unwrap_or_default(),
                )
            })
            .collect(),
    )
}

fn policy(max_files: u32, max_total: u64) -> AttachmentPolicy {
    AttachmentPolicy {
        enabled: true,
        max_file_bytes: 1024 * 1024,
        max_total_bytes: max_total,
        max_file_count: max_files,
        allowed_mime_types: Vec::new(),
    }
}

struct Run {
    policy: AttachmentPolicy,
    scanner: Arc<dyn AttachmentScanner>,
    scanning: bool,
}

impl Run {
    fn within(policy: AttachmentPolicy) -> Self {
        Self {
            policy,
            scanner: Arc::new(NoOpScanner),
            scanning: false,
        }
    }

    fn scanned_by(self, scanner: Arc<dyn AttachmentScanner>) -> Self {
        Self {
            scanner,
            scanning: true,
            ..self
        }
    }

    async fn place(&self, body: &ChatCompletionBody) -> Result<(PlacedFiles, Vec<ChatMessage>)> {
        let loaded = history(body);
        let files = split_files(body, &loaded, true, Vec::new());
        let mut messages = loaded.messages;
        let db = Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")?;
        let kek = Arc::new(
            RootKek::from_secret(&secrecy::SecretString::from("k".repeat(32)))
                .map_err(GatewayError::Internal)?,
        );
        let authed = AuthContext::for_test(
            crate::ids::TenantId::new(Uuid::new_v4()),
            crate::ids::UserId::new(Uuid::new_v4()),
        );
        let admin = crate::web::test_admin::CountingAdmin::serving(None);
        let placed = place_turn_files(
            &FileScope {
                db: &db,
                kek: &kek,
                authed: &authed,
                admin: &admin,
                policy: &self.policy,
                scanner: &self.scanner,
                scanning_entitled: self.scanning,
            },
            files,
            &mut messages,
        )
        .await?;
        Ok((placed, messages))
    }
}

fn names(message: &ChatMessage) -> Vec<&str> {
    message
        .attachments
        .iter()
        .map(|attachment| attachment.filename.as_str())
        .collect()
}

#[test]
fn the_latest_user_messages_files_are_the_current_turn_and_earlier_ones_are_carried() {
    let turn = body(vec![
        user("first", vec![image("one.png", PNG_ONE)]),
        assistant("seen"),
        user("second", vec![image("two.png", PNG_TWO)]),
    ]);
    let files = split_files(&turn, &history(&turn), true, Vec::new());
    assert_eq!(files.current_at, Some(2));
    assert_eq!(files.current.len(), 1);
    assert_eq!(files.current[0].filename, "two.png");
    assert_eq!(files.carried[0].len(), 1);
    assert!(files.carried[1].is_empty());
    assert!(files.carried[2].is_empty());
}

#[test]
fn a_replayed_turn_has_no_current_files() {
    let turn = body(vec![user("first", vec![image("one.png", PNG_ONE)])]);
    let files = split_files(&turn, &history(&turn), false, Vec::new());
    assert!(!files.has_current());
    assert!(!files.has_carried());
}

#[test]
fn stored_files_are_carried_on_the_stored_message_they_belong_to() {
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    let loaded = LoadedHistory::from_stored(super::super::persist::StoredPath {
        ids: vec![first, second],
        messages: vec![
            ChatMessage::text(MessageRole::User, "first".into()),
            ChatMessage::text(MessageRole::Assistant, "seen".into()),
        ],
    })
    .followed_by(ChatMessage::text(MessageRole::User, "next".into()));
    let stored = StoredFile {
        id: Uuid::new_v4(),
        message_id: first,
        mime: "image/png".into(),
        size_bytes: 70,
    };
    let turn = body(vec![user("next", vec![image("new.png", PNG_TWO)])]);
    let files = split_files(&turn, &loaded, true, vec![stored]);
    assert_eq!(files.current_at, Some(2));
    assert_eq!(files.current.len(), 1);
    assert!(matches!(
        files.carried[0].as_slice(),
        [PendingFile::Stored(_)]
    ));
    assert!(files.carried[1].is_empty());
    assert!(files.carried[2].is_empty());
}

#[tokio::test]
async fn an_earlier_image_stays_on_the_message_it_was_attached_to() -> Result<()> {
    let turn = body(vec![
        user("describe it", vec![image("one.png", PNG_ONE)]),
        assistant("a dot"),
        user("what colour was it", Vec::new()),
    ]);
    let (placed, messages) = Run::within(policy(10, 30 * 1024 * 1024))
        .place(&turn)
        .await?;
    assert_eq!(names(&messages[0]), vec!["one.png"]);
    assert!(messages[2].attachments.is_empty());
    assert_eq!(placed.count, 1);
    assert_eq!(placed.current_bytes, 0);
    assert_eq!(placed.omitted, 0);
    Ok(())
}

#[tokio::test]
async fn over_the_count_limit_the_oldest_attachment_is_left_out() -> Result<()> {
    let turn = body(vec![
        user("oldest", vec![image("oldest.png", PNG_ONE)]),
        assistant("ok"),
        user("newer", vec![image("newer.png", PNG_TWO)]),
        assistant("ok"),
        user("latest", vec![image("latest.png", PNG_ONE)]),
    ]);
    let (placed, messages) = Run::within(policy(2, 30 * 1024 * 1024))
        .place(&turn)
        .await?;
    assert!(messages[0].attachments.is_empty());
    assert_eq!(names(&messages[2]), vec!["newer.png"]);
    assert_eq!(names(&messages[4]), vec!["latest.png"]);
    assert_eq!(placed.count, 2);
    assert_eq!(placed.omitted, 1);
    Ok(())
}

#[tokio::test]
async fn once_one_earlier_attachment_is_over_the_size_budget_every_older_one_is_left_out()
-> Result<()> {
    let turn = body(vec![
        user(
            "oldest small",
            vec![text_file("small.md", "tiny-older-marker")],
        ),
        user("newer large", vec![image("large.png", PNG_TWO)]),
        user("latest", vec![image("latest.png", PNG_ONE)]),
    ]);
    let (placed, messages) = Run::within(policy(10, 100)).place(&turn).await?;
    assert_eq!(names(&messages[2]), vec!["latest.png"]);
    assert!(messages[1].attachments.is_empty());
    assert!(!messages[0].content.contains("tiny-older-marker"));
    assert_eq!(placed.omitted, 2);
    Ok(())
}

#[tokio::test]
async fn the_current_turn_over_the_limit_is_still_refused() {
    let turn = body(vec![user(
        "two now",
        vec![image("a.png", PNG_ONE), image("b.png", PNG_TWO)],
    )]);
    let refused = Run::within(policy(1, 30 * 1024 * 1024))
        .place(&turn)
        .await
        .err()
        .map(|error| error.ellmgate_error_code().map(str::to_string));
    assert_eq!(
        refused,
        Some(Some(ATTACHMENT_LIMIT_EXCEEDED_CODE.to_string()))
    );
}

#[tokio::test]
async fn an_earlier_file_the_policy_no_longer_allows_is_left_out_not_refused() -> Result<()> {
    let turn = body(vec![
        user("report", vec![file("report.pdf", "application/pdf", PDF)]),
        user("image", vec![image("now.png", PNG_ONE)]),
    ]);
    let allow_png = AttachmentPolicy {
        allowed_mime_types: vec!["image/png".into()],
        ..policy(10, 30 * 1024 * 1024)
    };
    let (placed, messages) = Run::within(allow_png).place(&turn).await?;
    assert!(messages[0].attachments.is_empty());
    assert_eq!(names(&messages[1]), vec!["now.png"]);
    assert_eq!(placed.omitted, 1);
    Ok(())
}

#[tokio::test]
async fn with_attachments_turned_off_earlier_files_are_left_out() -> Result<()> {
    let turn = body(vec![
        user("first", vec![image("one.png", PNG_ONE)]),
        user("next", Vec::new()),
    ]);
    let disabled = AttachmentPolicy {
        enabled: false,
        ..policy(10, 30 * 1024 * 1024)
    };
    let (placed, messages) = Run::within(disabled).place(&turn).await?;
    assert!(
        messages
            .iter()
            .all(|message| message.attachments.is_empty())
    );
    assert_eq!(placed.omitted, 1);
    Ok(())
}

#[tokio::test]
async fn an_unreadable_earlier_file_is_left_out() -> Result<()> {
    let turn = body(vec![
        user("first", vec![image("broken.png", "not base64!")]),
        user("mismatch", vec![image("fake.png", PDF)]),
        user("next", Vec::new()),
    ]);
    let (placed, messages) = Run::within(policy(10, 30 * 1024 * 1024))
        .place(&turn)
        .await?;
    assert!(
        messages
            .iter()
            .all(|message| message.attachments.is_empty())
    );
    assert_eq!(placed.omitted, 2);
    Ok(())
}

#[tokio::test]
async fn the_scanner_still_checks_every_earlier_attachment_sent_again() -> Result<()> {
    let carried = body(vec![
        user("first", vec![image("one.png", PNG_ONE)]),
        user("next", Vec::new()),
    ]);
    let (placed, messages) = Run::within(policy(10, 30 * 1024 * 1024))
        .scanned_by(Arc::new(RejectingScanner))
        .place(&carried)
        .await?;
    assert!(messages[0].attachments.is_empty());
    assert_eq!(placed.omitted, 1);

    let current = body(vec![user("now", vec![image("one.png", PNG_ONE)])]);
    let refused = Run::within(policy(10, 30 * 1024 * 1024))
        .scanned_by(Arc::new(RejectingScanner))
        .place(&current)
        .await
        .err()
        .map(|error| error.ellmgate_error_code().map(str::to_string));
    assert_eq!(refused, Some(Some("attachment_infected".to_string())));
    Ok(())
}

#[tokio::test]
async fn an_earlier_text_file_is_inlined_into_its_own_message() -> Result<()> {
    let turn = body(vec![
        user(
            "read this",
            vec![text_file("notes.md", "carried-notes-marker")],
        ),
        assistant("read"),
        user("and now", Vec::new()),
    ]);
    let (placed, messages) = Run::within(policy(10, 30 * 1024 * 1024))
        .place(&turn)
        .await?;
    assert!(messages[0].content.contains("carried-notes-marker"));
    assert!(messages[0].content.contains("notes.md"));
    assert!(!messages[2].content.contains("carried-notes-marker"));
    assert_eq!(placed.count, 1);
    Ok(())
}

#[tokio::test]
async fn files_the_client_already_left_out_are_counted() -> Result<()> {
    let mut turn = body(vec![user("hi", Vec::new())]);
    turn.client_omitted_attachments = 3;
    let (placed, _) = Run::within(policy(10, 30 * 1024 * 1024))
        .place(&turn)
        .await?;
    assert_eq!(placed.omitted, 3);
    Ok(())
}

#[test]
fn the_model_is_told_when_earlier_files_were_left_out() {
    let mut messages = vec![ChatMessage::text(MessageRole::User, "hi".into())];
    note_omitted(&mut messages, 0);
    assert_eq!(messages.len(), 1);
    note_omitted(&mut messages, 2);
    assert_eq!(messages[0].role, MessageRole::System);
    assert!(messages[0].content.starts_with(OMITTED_NOTE_LEAD));
    assert!(messages[0].content.contains("2 left out"));
}

#[test]
fn the_client_notice_header_carries_the_count_only_when_something_was_left_out() {
    let untouched = with_attachment_notice(().into_response(), 0);
    assert!(
        untouched
            .headers()
            .get(ATTACHMENTS_OMITTED_HEADER)
            .is_none()
    );
    let noticed = with_attachment_notice(().into_response(), 4);
    assert_eq!(
        noticed
            .headers()
            .get(ATTACHMENTS_OMITTED_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("4")
    );
}

#[test]
fn the_budget_admits_files_until_any_limit_is_reached() {
    let budget = Budget::for_policy(&policy(2, 100));
    assert!(budget.admits(60, false));
    let after_one = budget.take(60, false);
    assert!(!after_one.admits(41, false));
    assert!(after_one.admits(40, false));
    let after_two = after_one.take(40, false);
    assert!(!after_two.admits(0, false));
    assert!(!budget.fits_one(MAX_FILE_BYTES + 1));
}
