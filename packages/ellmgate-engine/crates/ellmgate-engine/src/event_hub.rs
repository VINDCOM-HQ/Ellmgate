use std::sync::OnceLock;

use ellmgate_engine_api::EventFrame;
use serde_json::{Value, json};
use tokio::sync::broadcast;

use crate::event_kind::{EventKind, Visibility};

pub const GLOBAL_DIRECTORY: &str = "global";

#[derive(Clone)]
pub struct Notice {
    pub directory: String,
    pub kind: Option<EventKind>,
    pub payload: Value,
    pub frame: Option<EventFrame>,
}

static CHANNEL: OnceLock<broadcast::Sender<Notice>> = OnceLock::new();

fn channel() -> &'static broadcast::Sender<Notice> {
    CHANNEL.get_or_init(|| broadcast::channel(1024).0)
}

pub fn subscribe() -> broadcast::Receiver<Notice> {
    channel().subscribe()
}

pub(crate) fn frame_workspace(directory: &str) -> Option<String> {
    (!directory.is_empty() && directory != GLOBAL_DIRECTORY).then(|| directory.to_string())
}

pub fn publish(directory: &str, kind: EventKind, properties: Value) {
    let frame = match kind.visibility() {
        Visibility::Public => {
            crate::api_v1::events::frame(kind, frame_workspace(directory), &properties)
        }
        Visibility::Internal => None,
    };
    let payload = json!({ "type": kind.name(), "properties": properties });
    let _ = channel().send(Notice {
        directory: directory.to_string(),
        kind: Some(kind),
        payload,
        frame,
    });
}

pub fn publish_provision_updated() {
    publish(GLOBAL_DIRECTORY, EventKind::ProvisioningChanged, json!({}));
}
