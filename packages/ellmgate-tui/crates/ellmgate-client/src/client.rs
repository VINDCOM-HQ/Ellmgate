mod audit_events;
mod call;
mod catalog;
mod harness;
mod listed_trigger;
mod policy;
mod recovery_notices;
mod sessions;
mod streams;
mod turns;

#[cfg(test)]
mod device_reports_tests;
#[cfg(test)]
mod harness_tests;
#[cfg(test)]
mod idempotency_tests;
#[cfg(test)]
mod policy_tests;

use ellmgate_engine_api::handshake::{ClientIdentity, ClientType};
use ellmgate_engine_api::version::{CLIENT_HEADER, WORKSPACE_HEADER};

pub use audit_events::AuditDelivery;
#[cfg(test)]
pub(crate) use call::classify_reply;
pub use call::{EngineError, EngineIncompatible};
pub(crate) use call::{decode as decode_reply, engine_error, refusal_of};
pub use harness::{IMPROVEMENT_UNAVAILABLE_CODE, is_improvement_unavailable};
pub use listed_trigger::ListedTriggerResult;
pub use policy::{POLICY_HOLD_CODE, is_engine_update_required, is_gone, is_policy_hold};
pub use turns::TurnRequest;

pub(crate) const API_PREFIX: &str = "/api/v1";
const INVALID_ENGINE_URL: &str =
    "The engine address must use HTTPS or an allowed loopback connection.";

#[derive(Clone)]
pub struct Client {
    base: String,
    transport: crate::transport::Transport,
    auth: Option<(String, String)>,
    workspace: Option<String>,
    identity: String,
    #[cfg(unix)]
    unix_socket: Option<std::path::PathBuf>,
}

pub fn client_identity() -> ClientIdentity {
    ClientIdentity::new(
        ClientType::Tui,
        ellmgate_product_version::current(),
        ellmgate_product_version::API_REVISION,
    )
}

fn basic_auth_header(user: &str, pass: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let raw = format!("{user}:{pass}");
    let bytes = raw.as_bytes();
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        encoded.push(ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
        encoded.push(ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
        encoded.push(if chunk.len() > 1 {
            ALPHABET[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        encoded.push(if chunk.len() > 2 {
            ALPHABET[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    format!("Basic {encoded}")
}

impl Client {
    pub fn new(base_url: impl Into<String>) -> Self {
        Self::from_tcp(crate::transport::engine_base_url(
            &base_url.into(),
            ellmgate_engine_api::launch::development_transport(),
            false,
        ))
    }

    pub fn for_attach(base_url: &str, reuse_local_engine: bool) -> anyhow::Result<Self> {
        let allow_developer_http = ellmgate_engine_api::launch::development_transport();
        let url =
            crate::transport::engine_base_url(base_url, allow_developer_http, reuse_local_engine)
                .ok_or_else(|| anyhow::anyhow!(INVALID_ENGINE_URL))?;
        Ok(Self::from_tcp(Some(url)))
    }

    fn from_tcp(url: Option<reqwest::Url>) -> Self {
        let (base, transport) = match url {
            Some(url) => (
                url.as_str().trim_end_matches('/').to_owned(),
                crate::transport::local_http_client(),
            ),
            None => (String::new(), Err(INVALID_ENGINE_URL.to_owned())),
        };
        Self {
            base,
            transport: crate::transport::Transport::Tcp(transport),
            auth: None,
            workspace: None,
            identity: client_identity().header_value(),
            #[cfg(unix)]
            unix_socket: None,
        }
    }

    #[cfg(unix)]
    pub fn new_unix(socket_path: impl Into<std::path::PathBuf>) -> Self {
        let socket = socket_path.into();
        Self {
            base: String::from("http://localhost"),
            transport: crate::transport::Transport::Unix(crate::transport::UnixTransport::new(
                socket.clone(),
            )),
            auth: None,
            workspace: None,
            identity: client_identity().header_value(),
            unix_socket: Some(socket),
        }
    }

    pub fn with_basic_auth(self, user: impl Into<String>, pass: impl Into<String>) -> Self {
        Self {
            auth: Some((user.into(), pass.into())),
            ..self
        }
    }

    pub fn with_workspace(self, workspace: impl Into<String>) -> Self {
        Self {
            workspace: Some(workspace.into()),
            ..self
        }
    }

    pub fn workspace(&self) -> Option<&str> {
        self.workspace.as_deref()
    }

    fn handshake_headers(&self) -> Vec<(String, String)> {
        let mut headers = vec![(CLIENT_HEADER.to_string(), self.identity.clone())];
        if let Some(workspace) = &self.workspace {
            headers.push((
                WORKSPACE_HEADER.to_string(),
                crate::transport::encode_component(workspace),
            ));
        }
        if let Some((user, pass)) = &self.auth {
            headers.push(("authorization".to_string(), basic_auth_header(user, pass)));
        }
        headers
    }

    pub(crate) fn request(
        &self,
        method: reqwest::Method,
        path: &str,
    ) -> crate::transport::ReqBuilder {
        crate::transport::ReqBuilder::new(
            self.transport.clone(),
            self.base.clone(),
            method,
            format!("{API_PREFIX}{path}"),
            self.handshake_headers(),
        )
    }

    fn get(&self, path: &str) -> crate::transport::ReqBuilder {
        self.request(reqwest::Method::GET, path)
    }
}

pub(crate) fn segment(value: &str) -> String {
    crate::transport::encode_component(value)
}
