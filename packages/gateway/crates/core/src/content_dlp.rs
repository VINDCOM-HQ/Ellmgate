use std::sync::Arc;

use async_trait::async_trait;

use crate::auth_context::AuthContext;
use crate::error::Result;
pub use crate::reply_redactor::ReplyDetector;

pub trait ReplyMasker: Send + Sync {
    fn mask(&self, text: &str) -> String;
    fn stream(&self) -> Box<dyn StreamMasker>;
}

pub trait StreamMasker: Send {
    fn feed(&mut self, delta: &str) -> String;
    fn finish(&mut self) -> String;
}

pub struct PassthroughStream;

impl StreamMasker for PassthroughStream {
    fn feed(&mut self, delta: &str) -> String {
        delta.to_string()
    }

    fn finish(&mut self) -> String {
        String::new()
    }
}

#[must_use]
pub fn mask_reply(masker: Option<&Arc<dyn ReplyMasker>>, text: &str) -> String {
    match masker {
        Some(masker) => masker.mask(text),
        None => text.to_string(),
    }
}

#[must_use]
pub fn reply_stream(masker: Option<&Arc<dyn ReplyMasker>>) -> Box<dyn StreamMasker> {
    match masker {
        Some(masker) => masker.stream(),
        None => Box::new(PassthroughStream),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DlpRecording {
    Every,
    BlocksOnly,
    Nothing,
}

#[derive(Debug, Clone, Copy)]
pub struct DlpScanContext {
    pub surface: &'static str,
    pub request_id: Option<uuid::Uuid>,
    pub session_id: Option<uuid::Uuid>,
    pub recording: DlpRecording,
}

impl DlpScanContext {
    #[must_use]
    pub const fn surface(surface: &'static str) -> Self {
        Self {
            surface,
            request_id: None,
            session_id: None,
            recording: DlpRecording::Every,
        }
    }

    #[must_use]
    pub const fn as_history(mut self) -> Self {
        self.recording = DlpRecording::BlocksOnly;
        self
    }

    #[must_use]
    pub const fn unrecorded(mut self) -> Self {
        self.recording = DlpRecording::Nothing;
        self
    }

    #[must_use]
    pub fn records(&self, action: &str) -> bool {
        match self.recording {
            DlpRecording::Every => true,
            DlpRecording::BlocksOnly => action == "block",
            DlpRecording::Nothing => false,
        }
    }

    #[must_use]
    pub const fn with_request(mut self, request_id: uuid::Uuid) -> Self {
        self.request_id = Some(request_id);
        self
    }

    #[must_use]
    pub const fn with_session(mut self, session_id: uuid::Uuid) -> Self {
        self.session_id = Some(session_id);
        self
    }
}

pub const DLP_BLOCKED_CODE: &str = "dlp_blocked";
pub const DLP_REPLY_WITHHELD_CODE: &str = "dlp_reply_withheld";
pub const DLP_POLICY_UNAVAILABLE_CODE: &str = "dlp_policy_unavailable";

pub const DLP_SURFACE_CHAT_PROMPT: &str = "chat_prompt";
pub const DLP_SURFACE_CHAT_REPLAY: &str = "chat_replay";
pub const DLP_SURFACE_SYSTEM_OVERRIDE: &str = "system_override";
pub const DLP_SURFACE_TOOL_ARGUMENTS: &str = "tool_arguments";
pub const DLP_SURFACE_TOOL_RESULT: &str = "tool_result";
pub const DLP_SURFACE_ASSISTANT_REPLY: &str = "assistant_reply";
pub const DLP_SURFACE_EMBEDDINGS: &str = "embeddings";
pub const DLP_SURFACE_MCP_CALL: &str = "mcp_call";
pub const DLP_SURFACE_WEB_SEARCH: &str = "web_search";
pub const DLP_SURFACE_WEB_FETCH: &str = "web_fetch";
pub const DLP_SURFACE_EVAL_PROMPT: &str = "eval_prompt";
pub const DLP_SURFACE_CANARY_CONTEXT: &str = "canary_context";

#[derive(Clone, Default)]
pub struct ScanOutcome {
    pub text: String,
    pub reply_masker: Option<Arc<dyn ReplyMasker>>,
    pub redactions: usize,
}

impl ScanOutcome {
    pub fn untouched(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            reply_masker: None,
            redactions: 0,
        }
    }
}

#[async_trait]
pub trait ContentScanner: Send + Sync + 'static {
    async fn process(
        &self,
        auth: &AuthContext,
        ctx: &DlpScanContext,
        inbound: &str,
    ) -> Result<ScanOutcome>;

    async fn reply_detector(
        &self,
        _auth: &AuthContext,
        _ctx: &DlpScanContext,
    ) -> Result<Option<Box<dyn ReplyDetector>>> {
        Ok(None)
    }

    async fn canary_plant(&self, _auth: &AuthContext) -> Result<Option<String>> {
        Ok(None)
    }
}

pub struct NoOpContentScanner;

#[async_trait]
impl ContentScanner for NoOpContentScanner {
    async fn process(
        &self,
        _auth: &AuthContext,
        _ctx: &DlpScanContext,
        inbound: &str,
    ) -> Result<ScanOutcome> {
        Ok(ScanOutcome::untouched(inbound))
    }
}

#[cfg(test)]
mod reply_masker_tests {
    use std::sync::Arc;

    use super::{ReplyMasker, StreamMasker, mask_reply, reply_stream};

    struct Upper;

    impl ReplyMasker for Upper {
        fn mask(&self, text: &str) -> String {
            text.to_uppercase()
        }

        fn stream(&self) -> Box<dyn StreamMasker> {
            Box::new(UpperStream)
        }
    }

    struct UpperStream;

    impl StreamMasker for UpperStream {
        fn feed(&mut self, delta: &str) -> String {
            delta.to_uppercase()
        }

        fn finish(&mut self) -> String {
            String::from("!")
        }
    }

    #[test]
    fn no_masker_passes_a_reply_through_untouched() {
        assert_eq!(mask_reply(None, "hello"), "hello");
    }

    #[test]
    fn no_masker_streams_every_delta_as_it_arrives() {
        let mut stream = reply_stream(None);
        assert_eq!(stream.feed("hello "), "hello ");
        assert_eq!(stream.feed("world"), "world");
        assert_eq!(stream.finish(), "");
    }

    #[test]
    fn the_community_scanner_offers_no_streamed_reply_detector() {
        let auth = crate::auth_context::AuthContext::for_test(
            crate::ids::TenantId::new(uuid::Uuid::new_v4()),
            crate::ids::UserId::new(uuid::Uuid::new_v4()),
        );
        let detector = futures::executor::block_on(super::ContentScanner::reply_detector(
            &super::NoOpContentScanner,
            &auth,
            &super::DlpScanContext::surface(super::DLP_SURFACE_ASSISTANT_REPLY),
        ));
        assert!(matches!(detector, Ok(None)));
    }

    #[test]
    fn history_records_only_blocks_and_an_unrecorded_scan_records_nothing() {
        let fresh = super::DlpScanContext::surface(super::DLP_SURFACE_CHAT_PROMPT);
        assert!(fresh.records("redact") && fresh.records("observe") && fresh.records("block"));
        let history = fresh.as_history();
        assert!(history.records("block"));
        assert!(
            !history.records("redact") && !history.records("observe") && !history.records("alert")
        );
        let quiet = fresh.unrecorded();
        assert!(!quiet.records("block") && !quiet.records("redact"));
    }

    #[test]
    fn the_community_scanner_plants_no_canary() {
        let auth = crate::auth_context::AuthContext::for_test(
            crate::ids::TenantId::new(uuid::Uuid::new_v4()),
            crate::ids::UserId::new(uuid::Uuid::new_v4()),
        );
        let planted = futures::executor::block_on(super::ContentScanner::canary_plant(
            &super::NoOpContentScanner,
            &auth,
        ));
        assert!(matches!(planted, Ok(None)));
    }

    #[test]
    fn an_installed_masker_rewrites_whole_replies_and_streams() {
        let masker: Arc<dyn ReplyMasker> = Arc::new(Upper);
        assert_eq!(mask_reply(Some(&masker), "abc"), "ABC");
        let mut stream = reply_stream(Some(&masker));
        assert_eq!(stream.feed("ab"), "AB");
        assert_eq!(stream.finish(), "!");
    }
}
