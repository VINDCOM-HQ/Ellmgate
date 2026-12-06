use async_trait::async_trait;
use futures::future::BoxFuture;
use gateway_core::content_dlp::{DlpScanContext, ScanOutcome};
use gateway_core::reply_redactor::{ReplyScan, ReplySpan};

use super::*;

const SECRET: &str = concat!("AKIA", "7QX2M9PL4RT8WZ3B");

fn pattern() -> regex::Regex {
    regex::Regex::new(r"AKIA[0-9A-Z]{16}").expect("pattern")
}

struct KeyScanner {
    block: bool,
}

struct KeyDetector {
    block: bool,
}

impl crate::content_dlp::ReplyDetector for KeyDetector {
    fn holdback(&self) -> usize {
        32
    }

    fn scan(&mut self, text: &str, _window_start: usize) -> ReplyScan {
        let spans: Vec<ReplySpan> = pattern()
            .find_iter(text)
            .map(|found| ReplySpan {
                start: found.start(),
                end: found.end(),
                replacement: Some(String::from("[REDACTED]")),
                tag: 0,
            })
            .collect();
        if self.block && !spans.is_empty() {
            return ReplyScan::Block;
        }
        ReplyScan::Spans(spans)
    }

    fn commit(&mut self, _span: &ReplySpan) {}

    fn report(self: Box<Self>) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

#[async_trait]
impl crate::content_dlp::ContentScanner for KeyScanner {
    async fn process(
        &self,
        _auth: &AuthContext,
        _ctx: &DlpScanContext,
        inbound: &str,
    ) -> Result<ScanOutcome> {
        Ok(ScanOutcome::untouched(inbound))
    }

    async fn reply_detector(
        &self,
        _auth: &AuthContext,
        _ctx: &DlpScanContext,
    ) -> Result<Option<Box<dyn crate::content_dlp::ReplyDetector>>> {
        Ok(Some(Box::new(KeyDetector { block: self.block })))
    }
}

fn scope(block: bool) -> ReplyScreenScope {
    ReplyScreenScope {
        scanner: Some(Arc::new(KeyScanner { block })),
        authed: AuthContext::for_test(
            crate::ids::TenantId::new(Uuid::new_v4()),
            crate::ids::UserId::new(Uuid::new_v4()),
        ),
        scan_context: reply_scan_context(Uuid::new_v4(), Uuid::new_v4()),
    }
}

async fn forwarded(screen: Option<ReplyScreenScope>) -> String {
    let (delta_tx, delta_rx) = mpsc::unbounded_channel::<String>();
    let (sse_tx, mut sse_rx) = mpsc::channel(4096);
    let text = format!("The sub-agent found the key {SECRET} in the vault notes and stopped.");
    for c in text.chars() {
        delta_tx.send(c.to_string()).expect("open channel");
    }
    drop(delta_tx);
    forward_subagent_deltas(delta_rx, Some(sse_tx), String::from("call_1"), screen).await;
    let mut frames = String::new();
    while let Ok(Ok(event)) = sse_rx.try_recv() {
        frames.push_str(&format!("{event:?}"));
    }
    frames
}

fn assert_no_fragment(frames: &str) {
    for width in 4..=SECRET.len() {
        for start in 0..=SECRET.len() - width {
            let fragment = &SECRET[start..start + width];
            assert!(
                !frames.contains(fragment),
                "fragment {fragment:?}: {frames}"
            );
        }
    }
}

#[tokio::test]
async fn a_secret_in_sub_agent_output_never_reaches_the_client() {
    let frames = forwarded(Some(scope(false))).await;
    assert_no_fragment(&frames);
    assert!(frames.contains("[REDACTED]"), "{frames}");
    assert!(frames.contains("stopped."), "{frames}");
}

#[tokio::test]
async fn a_blocked_sub_agent_stream_stops_before_the_secret() {
    let frames = forwarded(Some(scope(true))).await;
    assert_no_fragment(&frames);
    assert!(!frames.contains("stopped."), "{frames}");
}

#[tokio::test]
async fn without_a_scanner_sub_agent_output_streams_untouched() {
    let frames = forwarded(None).await;
    assert!(frames.contains("subagent.text.appended"), "{frames}");
}
