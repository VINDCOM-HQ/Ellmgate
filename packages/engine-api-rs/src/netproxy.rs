use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetproxyEventKind {
    Listening,
    Accept,
    AcceptDropped,
    ConnectAllowed,
    ConnectDenied,
    ConnectWouldDeny,
    Error,
    Shutdown,
}

impl NetproxyEventKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Listening => "listening",
            Self::Accept => "accept",
            Self::AcceptDropped => "accept_dropped",
            Self::ConnectAllowed => "connect_allowed",
            Self::ConnectDenied => "connect_denied",
            Self::ConnectWouldDeny => "connect_would_deny",
            Self::Error => "error",
            Self::Shutdown => "shutdown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NetproxyProto {
    Http,
    Socks5,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetproxyListeners {
    pub http: String,
    pub socks: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unix_socks: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetproxyPack {
    CategoryPack,
    ThreatFeedPack,
}

impl NetproxyPack {
    pub const fn label(self) -> &'static str {
        match self {
            Self::CategoryPack => "category pack",
            Self::ThreatFeedPack => "threat feed pack",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetproxyPackRejection {
    pub pack: NetproxyPack,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum NetproxyAnnouncement {
    Listening(NetproxyListeners),
    PackDigestMismatch(NetproxyPackRejection),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebDecisionReason {
    WebPolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebDecisionDetail {
    Policy,
    Category,
    ThreatFeed,
    UnrecognisedHost,
    CategoriesUnavailable,
    ThreatFeedUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDecisionRecord {
    pub host: String,
    pub reason: WebDecisionReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<WebDecisionDetail>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum WebDecision {
    ConnectDenied(WebDecisionRecord),
    ConnectWouldDeny(WebDecisionRecord),
}

impl WebDecision {
    pub const fn kind(&self) -> NetproxyEventKind {
        match self {
            Self::ConnectDenied(_) => NetproxyEventKind::ConnectDenied,
            Self::ConnectWouldDeny(_) => NetproxyEventKind::ConnectWouldDeny,
        }
    }

    pub const fn record(&self) -> &WebDecisionRecord {
        match self {
            Self::ConnectDenied(record) | Self::ConnectWouldDeny(record) => record,
        }
    }
}
