use std::path::{Component, Path};
use std::time::Duration;

use base64::Engine as _;
use ellmgate_engine_api::terminal::{
    CreateTerminalRequest, Terminal, TerminalSize, UpdateTerminalRequest,
};
use ellmgate_engine_api::version::WORKSPACE_HEADER;
use reqwest::Method;
use serde::Deserialize;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest, http::HeaderValue, protocol::WebSocketConfig,
};

use crate::enrollment::{self, Endpoint};
use crate::ipc_error::{IpcError, IpcErrorCode};
use crate::startup::ServerReadyData;

const TERMINALS_PATH: &str = "/api/v1/terminals";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REPLY_BYTES: usize = 16 * 1024;
pub(crate) const INPUT_LIMIT: usize = 64 * 1024;

#[cfg(unix)]
type WireStream = tokio::net::UnixStream;
#[cfg(not(unix))]
type WireStream = tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>;
pub(crate) type TerminalStream = WebSocketStream<WireStream>;

#[derive(Deserialize)]
struct Reply {
    data: Terminal,
}

pub(crate) struct TerminalConnection {
    endpoint: Endpoint,
    client: reqwest::Client,
    workspace: String,
}

#[derive(Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
enum ShellLanguage {
    Shell,
    Sh,
    Bash,
    Zsh,
    Powershell,
}

#[derive(Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct TerminalCommand {
    language: ShellLanguage,
    text: String,
}

impl TerminalCommand {
    fn request(self) -> Result<CreateTerminalRequest, IpcError> {
        if self.text.len() > 8192
            || self.text.trim().is_empty()
            || self.text.chars().any(|c| {
                (c.is_control() && !matches!(c, '\n' | '\t'))
                    || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
        {
            return Err(IpcErrorCode::InvalidRequest.into());
        }
        let program = match self.language {
            ShellLanguage::Shell if cfg!(windows) => "powershell",
            ShellLanguage::Shell | ShellLanguage::Sh => "/bin/sh",
            ShellLanguage::Bash => "bash",
            ShellLanguage::Zsh => "zsh",
            ShellLanguage::Powershell if cfg!(windows) => "powershell",
            ShellLanguage::Powershell => "pwsh",
        };
        let args = if matches!(program, "powershell" | "pwsh") {
            let encoded = base64::engine::general_purpose::STANDARD.encode(self.text.as_bytes());
            let script = format!(
                "if ($null -eq [Console]::ReadLine()) {{ exit 1 }}\n\
                 $code = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}'))\n\
                 & ([scriptblock]::Create($code))\n\
                 if (-not $?) {{ if ($LASTEXITCODE) {{ exit $LASTEXITCODE }}; exit 1 }}"
            );
            let utf16: Vec<_> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
            vec![
                "-NoProfile".into(),
                "-EncodedCommand".into(),
                base64::engine::general_purpose::STANDARD.encode(utf16),
            ]
        } else {
            vec![
                "-c".into(),
                "IFS= read -r _ellmgate_start || exit 1\n_ellmgate_command=$1\nset --\neval \"$_ellmgate_command\"".into(),
                program.into(),
                self.text,
            ]
        };
        Ok(CreateTerminalRequest {
            command: Some(program.into()),
            args: Some(args),
            working_directory: None,
            title: Some("Command output".into()),
            env: None,
        })
    }
}

fn unavailable<E>(_: E) -> IpcError {
    IpcErrorCode::TerminalUnavailable.into()
}

impl TerminalConnection {
    pub(crate) fn new(ready: &ServerReadyData, directory: &str) -> Result<Self, IpcError> {
        if !valid_workspace(directory) || !Path::new(directory).is_dir() {
            return Err(IpcErrorCode::PathOutsideWorkspace.into());
        }
        let endpoint = enrollment::engine_endpoint(&ready.url, ready.password.as_deref())?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .timeout(CONNECT_TIMEOUT)
            .build()
            .map_err(unavailable)?;
        Ok(Self {
            endpoint,
            client,
            workspace: encode_workspace(directory),
        })
    }

    fn request(&self, method: Method, path: &str) -> Result<reqwest::RequestBuilder, IpcError> {
        Ok(self
            .endpoint
            .request(&self.client, method, path)?
            .header(WORKSPACE_HEADER, &self.workspace))
    }

    pub(crate) async fn create(
        &self,
        command: Option<TerminalCommand>,
    ) -> Result<String, IpcError> {
        let request = command.map(TerminalCommand::request).transpose()?;
        let builder = self.request(Method::POST, TERMINALS_PATH)?;
        let response = match request {
            Some(request) => builder.json(&request),
            None => builder.json(&serde_json::json!({})),
        }
        .send()
        .await
        .map_err(unavailable)?;
        let status = response.status();
        if status == reqwest::StatusCode::FORBIDDEN {
            return Err(IpcErrorCode::TerminalRestricted.into());
        }
        if !status.is_success() {
            return Err(IpcErrorCode::TerminalUnavailable.into());
        }
        let body = crate::remote_url::read_capped(response, MAX_REPLY_BYTES)
            .await
            .map_err(unavailable)?;
        let Reply { data } = serde_json::from_str(&body).map_err(unavailable)?;
        if !valid_terminal_id(&data.id) {
            return Err(IpcErrorCode::TerminalUnavailable.into());
        }
        Ok(data.id)
    }

    pub(crate) async fn connect(
        &self,
        app: &tauri::AppHandle,
        ready: &ServerReadyData,
        id: &str,
    ) -> Result<TerminalStream, IpcError> {
        let url = terminal_stream_url(&ready.url, id, cfg!(unix))?;
        let mut request = url.as_str().into_client_request().map_err(unavailable)?;
        let headers = request.headers_mut();
        headers.insert(
            WORKSPACE_HEADER,
            HeaderValue::from_str(&self.workspace).map_err(unavailable)?,
        );
        headers.insert(
            crate::engine_handshake::HEADER_NAME,
            HeaderValue::from_str(&crate::engine_handshake::client_header())
                .map_err(unavailable)?,
        );
        #[cfg(not(unix))]
        {
            let secret = ready
                .password
                .as_deref()
                .ok_or(IpcErrorCode::EngineNotLocal)?;
            let encoded =
                base64::engine::general_purpose::STANDARD.encode(format!("ellmgate:{secret}"));
            let mut authorization =
                HeaderValue::from_str(&format!("Basic {encoded}")).map_err(unavailable)?;
            authorization.set_sensitive(true);
            headers.insert("authorization", authorization);
        }
        let config = WebSocketConfig::default()
            .max_frame_size(Some(INPUT_LIMIT))
            .max_message_size(Some(INPUT_LIMIT));
        let connect = async {
            let stream = wire_stream(app, &url).await?;
            #[cfg(unix)]
            let handshake =
                tokio_tungstenite::client_async_with_config(request, stream, Some(config));
            #[cfg(not(unix))]
            let handshake = tokio_tungstenite::client_async_tls_with_config(
                request,
                stream,
                Some(config),
                None,
            );
            let (socket, _) = handshake.await.map_err(unavailable)?;
            Ok(socket)
        };
        tokio::time::timeout(CONNECT_TIMEOUT, connect)
            .await
            .map_err(unavailable)?
    }

    pub(crate) async fn resize(&self, id: &str, rows: u16, cols: u16) -> Result<(), IpcError> {
        self.request(Method::PATCH, &format!("{TERMINALS_PATH}/{id}"))?
            .json(&UpdateTerminalRequest {
                title: None,
                size: Some(TerminalSize { rows, cols }),
            })
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map(|_| ())
            .map_err(unavailable)
    }

    pub(crate) async fn remove(&self, id: &str) {
        if let Ok(request) = self.request(Method::DELETE, &format!("{TERMINALS_PATH}/{id}")) {
            let _ = request.send().await;
        }
    }
}

fn terminal_stream_url(base: &str, id: &str, unix_socket: bool) -> Result<reqwest::Url, IpcError> {
    let mut url = reqwest::Url::parse(base)
        .map_err(unavailable)?
        .join(&format!("{TERMINALS_PATH}/{id}/stream"))
        .map_err(unavailable)?;
    let scheme = match (url.scheme(), unix_socket) {
        ("https", false) => "wss",
        ("http" | "https", _) => "ws",
        _ => return Err(IpcErrorCode::EngineNotLocal.into()),
    };
    url.set_scheme(scheme).map_err(unavailable)?;
    Ok(url)
}

#[cfg(unix)]
async fn wire_stream(app: &tauri::AppHandle, _: &reqwest::Url) -> Result<WireStream, IpcError> {
    use tauri::Manager;
    let endpoint = app
        .try_state::<crate::engine_endpoint::EngineSocket>()
        .ok_or(IpcErrorCode::EngineNotLocal)?;
    crate::uds_proxy::connect_checked(&endpoint.path, endpoint.engine_pid)
        .await
        .ok_or_else(|| IpcErrorCode::EngineUnavailable.into())
}

#[cfg(not(unix))]
async fn wire_stream(
    _: &tauri::AppHandle,
    url: &reqwest::Url,
) -> Result<tokio::net::TcpStream, IpcError> {
    use std::net::{IpAddr, Ipv4Addr, SocketAddr};
    if url.host_str() != Some("127.0.0.1") {
        return Err(IpcErrorCode::EngineNotLocal.into());
    }
    let port = url
        .port_or_known_default()
        .ok_or(IpcErrorCode::EngineNotLocal)?;
    tokio::net::TcpStream::connect(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port))
        .await
        .map_err(unavailable)
}

fn valid_workspace(directory: &str) -> bool {
    let path = Path::new(directory);
    directory.len() <= 4096
        && path.is_absolute()
        && !directory.starts_with("//")
        && !directory.starts_with("\\\\")
        && !directory.chars().any(char::is_control)
        && !path
            .components()
            .any(|component| component == Component::ParentDir)
}

fn encode_workspace(directory: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in directory.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn valid_terminal_id(id: &str) -> bool {
    id.strip_prefix("tm_").is_some_and(|value| {
        value.len() == 26
            && value
                .bytes()
                .all(|byte| b"0123456789abcdefghjkmnpqrstvwxyz".contains(&byte))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tcp_terminals_preserve_tls_and_unix_terminals_use_the_verified_socket() {
        for (base, unix, scheme) in [
            ("https://127.0.0.1:4096", false, "wss"),
            ("https://127.0.0.1:4096", true, "ws"),
            ("http://127.0.0.1:4096", false, "ws"),
        ] {
            let url = terminal_stream_url(base, "te_123", unix).unwrap();
            assert_eq!(
                url.as_str(),
                format!("{scheme}://127.0.0.1:4096/api/v1/terminals/te_123/stream")
            );
        }
    }

    #[test]
    fn only_engine_terminal_ids_can_be_used_in_requests() {
        assert!(valid_terminal_id("tm_01jcz8k3m5n6p7q8r9s0t00001"));
        assert!(!valid_terminal_id("../sessions"));
        assert!(!valid_terminal_id("tm_01jcz8k3m5n6p7q8r9s0t0000/"));
    }

    #[test]
    fn workspace_header_encodes_paths_without_reinterpreting_special_characters() {
        assert_eq!(
            encode_workspace("C:\\dev\\a b%é"),
            "C%3A%5Cdev%5Ca%20b%25%C3%A9"
        );
        assert!(!valid_workspace("some/project"));
        assert!(!valid_workspace("//unc/share"));
        assert!(!valid_workspace("\\\\device\\foo"));
    }
}

#[cfg(test)]
mod command_tests {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    #[test]
    fn command_rejects_empty_and_hidden_control_text() {
        for text in [" ", "echo hidden\x1b", "echo \u{202e}hidden"] {
            assert!(
                TerminalCommand {
                    text: text.into(),
                    language: ShellLanguage::Shell
                }
                .request()
                .is_err()
            );
        }
    }

    #[test]
    fn command_waits_for_attachment_and_preserves_quoted_output_and_exit_status() {
        let text = if cfg!(windows) {
            "Write-Output 'quoted value'\nexit 7"
        } else {
            "printf '%s\\n' 'quoted value'\nexit 7"
        };
        let request = TerminalCommand {
            text: text.into(),
            language: ShellLanguage::Shell,
        }
        .request()
        .unwrap();
        let program = request.command.unwrap();
        let args = request.args.unwrap();
        let start = || {
            Command::new(&program)
                .args(&args)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        };
        let refused = start().wait_with_output().unwrap();
        assert!(refused.stdout.is_empty());
        assert_eq!(refused.status.code(), Some(1));
        let mut admitted = start();
        admitted.stdin.take().unwrap().write_all(b"\n").unwrap();
        let result = admitted.wait_with_output().unwrap();
        assert_eq!(
            String::from_utf8_lossy(&result.stdout).trim(),
            "quoted value"
        );
        assert_eq!(result.status.code(), Some(7));
    }
}
