use std::fmt;

use crate::errors::ErrorResponse;
use crate::version::{API_VERSION, EngineVersionInfo};

pub const HANDSHAKE_REFUSAL_STATUS: u16 = 409;
pub const CLIENT_API_UNSUPPORTED: &str = "client_api_unsupported";
pub const ENGINE_UPDATE_REQUIRED: &str = "engine_update_required";
pub const ENGINE_UPDATE_MESSAGE: &str = "Update Ellmgate on this device";
pub const CLIENT_UPDATE_MESSAGE: &str = "Update the Ellmgate extension";

const MAX_HEADER_BYTES: usize = 256;
const MAX_VERSION_BYTES: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClientType {
    Tui,
    Desktop,
    Vscode,
    Bot,
}

impl ClientType {
    pub const ALL: [ClientType; 4] = [Self::Tui, Self::Desktop, Self::Vscode, Self::Bot];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tui => "tui",
            Self::Desktop => "desktop",
            Self::Vscode => "vscode",
            Self::Bot => "bot",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == value)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientIdentity {
    pub client_type: ClientType,
    pub version: String,
    pub api: u32,
    pub revision: u32,
}

impl ClientIdentity {
    pub fn new(client_type: ClientType, version: impl Into<String>, revision: u32) -> Self {
        Self {
            client_type,
            version: version.into(),
            api: API_VERSION,
            revision,
        }
    }

    pub fn header_value(&self) -> String {
        format!(
            "{}/{}; api={}; rev={}",
            self.client_type.as_str(),
            self.version,
            self.api,
            self.revision
        )
    }

    pub fn parse(header: &str) -> Option<Self> {
        if header.len() > MAX_HEADER_BYTES || header.chars().any(char::is_control) {
            return None;
        }
        let mut segments = header.split(';').map(str::trim);
        let (kind, version) = segments.next()?.split_once('/')?;
        let client_type = ClientType::parse(kind)?;
        if !is_valid_version(version) {
            return None;
        }
        let mut api = None;
        let mut revision = None;
        for segment in segments {
            let (key, value) = segment.split_once('=')?;
            let number = parse_number(value)?;
            match key {
                "api" if api.is_none() => api = Some(number),
                "rev" if revision.is_none() => revision = Some(number),
                _ => return None,
            }
        }
        Some(Self {
            client_type,
            version: version.to_string(),
            api: api?,
            revision: revision?,
        })
    }
}

impl fmt::Display for ClientIdentity {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.header_value())
    }
}

fn is_valid_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= MAX_VERSION_BYTES
        && version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+'))
}

fn parse_number(value: &str) -> Option<u32> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandshakeRefusal {
    ClientApiUnsupported,
    EngineUpdateRequired,
}

impl HandshakeRefusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::ClientApiUnsupported => CLIENT_API_UNSUPPORTED,
            Self::EngineUpdateRequired => ENGINE_UPDATE_REQUIRED,
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::ClientApiUnsupported => CLIENT_UPDATE_MESSAGE,
            Self::EngineUpdateRequired => ENGINE_UPDATE_MESSAGE,
        }
    }

    pub fn status(self) -> u16 {
        HANDSHAKE_REFUSAL_STATUS
    }

    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            CLIENT_API_UNSUPPORTED => Some(Self::ClientApiUnsupported),
            ENGINE_UPDATE_REQUIRED => Some(Self::EngineUpdateRequired),
            _ => None,
        }
    }

    pub fn to_error_response(self) -> ErrorResponse {
        ErrorResponse::new(self.code(), self.message(), self.status())
    }
}

pub fn evaluate_client(
    engine: &EngineVersionInfo,
    header: Option<&str>,
) -> Result<ClientIdentity, HandshakeRefusal> {
    let client = header
        .and_then(ClientIdentity::parse)
        .ok_or(HandshakeRefusal::ClientApiUnsupported)?;
    if !engine.client_api.contains(client.api) {
        return Err(HandshakeRefusal::ClientApiUnsupported);
    }
    if client.api == engine.api.version && client.revision > engine.api.revision {
        return Err(HandshakeRefusal::EngineUpdateRequired);
    }
    Ok(client)
}
