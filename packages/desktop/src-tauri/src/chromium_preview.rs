use std::{
    io,
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use ellmgate_engine_api::netproxy::NetproxyAnnouncement;
use serde::de::DeserializeOwned;
use tauri::{AppHandle, Manager, Rect};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command as ProcessCommand},
    time::timeout,
};
use url::Url;

use crate::{ipc_error::IpcError, project_preview_policy::is_loopback};

#[path = "../../chromium-probe/src/protocol.rs"]
mod protocol;
pub(super) use protocol::{Command, Input, Response, Viewport};

const IO_TIMEOUT: Duration = Duration::from_secs(6);
const START_TIMEOUT: Duration = Duration::from_secs(20);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(7);

pub(super) struct Chromium {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    proxy: Option<Child>,
    profile: tempfile::TempDir,
    failed: bool,
    #[cfg(windows)]
    _reaper: crate::process_reaper::ProcessReaper,
}

impl Chromium {
    pub(super) async fn start(
        app: &AppHandle,
        executable: PathBuf,
        address: &Url,
        protected: &[Url],
        bounds: Rect,
    ) -> Result<Self, IpcError> {
        let (proxy, port) = start_proxy(app, address).await?;
        let profile = tempfile::Builder::new()
            .prefix("ellmgate-browser-")
            .tempdir()
            .map_err(unavailable)?;
        let working_directory = profile.path().join("browser");
        std::fs::create_dir(&working_directory).map_err(unavailable)?;
        let mut process = command(&executable);
        process
            .env("ELLMGATE_CHROMIUM_PREVIEW", "1")
            .env("ELLMGATE_CHROMIUM_PROBE_DIR", profile.path())
            .env("ELLMGATE_CHROMIUM_PROFILE_DIR", &working_directory)
            .env("TEMP", &working_directory)
            .env("TMP", &working_directory)
            .env("TMPDIR", &working_directory)
            .env("HOME", &working_directory)
            .env("USERPROFILE", &working_directory)
            .env("LOCALAPPDATA", &working_directory)
            .env("APPDATA", &working_directory)
            .env("XDG_CONFIG_HOME", &working_directory)
            .env("XDG_CACHE_HOME", &working_directory)
            .env("XDG_DATA_HOME", &working_directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(runtime) = executable.parent() {
            process.current_dir(runtime);
            #[cfg(target_os = "linux")]
            process
                .env("LD_LIBRARY_PATH", runtime)
                .env("LD_PRELOAD", "$ORIGIN/libcef.so");
        }
        let mut child = process.spawn().map_err(unavailable)?;
        #[cfg(windows)]
        let reaper = {
            let reaper = crate::process_reaper::ProcessReaper::install();
            reaper
                .adopt(child.id().ok_or_else(|| unavailable(()))?)
                .map_err(unavailable)?;
            reaper
                .adopt(proxy.id().ok_or_else(|| unavailable(()))?)
                .map_err(unavailable)?;
            reaper
        };
        let input = child.stdin.take().ok_or_else(|| unavailable(()))?;
        let output = BufReader::new(child.stdout.take().ok_or_else(|| unavailable(()))?);
        let opening = protocol::Open {
            version: protocol::VERSION,
            address: address.to_string(),
            protected: protected.iter().map(Url::to_string).collect(),
            proxy_port: port,
            viewport: viewport(Some(bounds)),
        };
        let mut session = Self {
            child,
            input,
            output,
            proxy: Some(proxy),
            profile,
            failed: false,
            #[cfg(windows)]
            _reaper: reaper,
        };
        let ready = timeout(START_TIMEOUT, async {
            write(&mut session.input, &opening).await?;
            read::<Response>(&mut session.output, 512).await
        })
        .await;
        if matches!(
            ready,
            Ok(Ok(Response::Ready {
                version: protocol::VERSION
            }))
        ) {
            Ok(session)
        } else {
            session.close().await;
            Err(unavailable(()))
        }
    }

    pub(super) async fn request(&mut self, operation: Command) -> Result<Response, IpcError> {
        if self.failed {
            return Err(unavailable(()));
        }
        let limit = if matches!(operation, Command::Capture | Command::Frame { .. }) {
            protocol::MAX_RESPONSE
        } else {
            64 * 1024
        };
        let result = timeout(IO_TIMEOUT, async {
            write(&mut self.input, &operation).await?;
            read(&mut self.output, limit).await
        })
        .await;
        match result {
            Ok(Ok(response)) => Ok(response),
            _ => {
                self.failed = true;
                let _ = self.child.start_kill();
                Err(unavailable(()))
            }
        }
    }

    pub(super) async fn resize(&mut self, bounds: Option<Rect>) -> Result<(), IpcError> {
        match self
            .request(Command::Resize {
                viewport: viewport(bounds),
            })
            .await?
        {
            Response::Ok => Ok(()),
            _ => Err(unavailable(())),
        }
    }

    pub(super) async fn close(mut self) {
        if !self.failed {
            let _ = timeout(
                Duration::from_millis(250),
                write(&mut self.input, &Command::Close),
            )
            .await;
        }
        drop(self.input);
        if !matches!(timeout(CLOSE_TIMEOUT, self.child.wait()).await, Ok(Ok(_))) {
            let _ = self.child.kill().await;
        }
        if let Some(mut proxy) = self.proxy.take() {
            let _ = proxy.kill().await;
        }
        #[cfg(windows)]
        drop(self._reaper);
        for _ in 0..12 {
            match std::fs::remove_dir_all(self.profile.path()) {
                Ok(()) => return,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return,
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
        tracing::warn!("Chromium temporary profile cleanup did not finish");
    }
}

pub(super) fn executable(app: &AppHandle) -> Result<Option<PathBuf>, IpcError> {
    #[cfg(target_os = "macos")]
    if !matches!(tauri_plugin_os::version(), tauri_plugin_os::Version::Semantic(major, _, _) if major >= 13)
    {
        return Ok(None);
    }
    #[cfg(debug_assertions)]
    if let Some(configured) = std::env::var_os("ELLMGATE_CHROMIUM_HELPER") {
        let path = PathBuf::from(configured);
        if !path.is_absolute() || !path.is_file() {
            return Err(unavailable(()));
        }
        return Ok(Some(path));
    }

    let directory = app
        .path()
        .resource_dir()
        .map_err(unavailable)?
        .join("desktop-browser");
    #[cfg(windows)]
    let path = directory.join("ellmgate_chromium.exe");
    #[cfg(target_os = "linux")]
    let path = directory.join("ellmgate-chromium-probe");
    #[cfg(target_os = "macos")]
    let path = directory.join("Ellmgate Browser.app/Contents/MacOS/ellmgate-chromium-probe");
    Ok(path.is_file().then_some(path))
}

pub(super) fn unavailable(_: impl Sized) -> IpcError {
    crate::ipc_error::IpcErrorCode::PreviewUnavailable.into()
}

fn viewport(bounds: Option<Rect>) -> Viewport {
    let Some(bounds) = bounds else {
        return Viewport {
            width: 0,
            height: 0,
        };
    };
    let physical = bounds.size.to_physical::<u32>(1.0);
    let width = f64::from(physical.width);
    let height = f64::from(physical.height);
    let scale = 1.0_f64
        .min(f64::from(protocol::MAX_EDGE) / width)
        .min(f64::from(protocol::MAX_EDGE) / height)
        .min((f64::from(protocol::MAX_PIXELS) / (width * height)).sqrt());
    let fitted = Viewport {
        width: (width * scale).floor().max(1.0) as u32,
        height: (height * scale).floor().max(1.0) as u32,
    };
    debug_assert!(fitted.valid() && !fitted.hidden());
    fitted
}

fn command(path: &Path) -> ProcessCommand {
    let mut child = ProcessCommand::new(path);
    child.env_clear().kill_on_drop(true);
    for key in [
        "SYSTEMROOT",
        "SYSTEMDRIVE",
        "WINDIR",
        "PATH",
        "LANG",
        "LANGUAGE",
        "LC_ALL",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS",
        "HOME",
        "USER",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "PROGRAMDATA",
    ] {
        if let Some(value) = std::env::var_os(key) {
            child.env(key, value);
        }
    }
    #[cfg(windows)]
    child.creation_flags(0x08000000);
    child
}

async fn start_proxy(app: &AppHandle, destination: &Url) -> Result<(Child, u16), IpcError> {
    let app_path = tauri::process::current_binary(&app.env()).map_err(unavailable)?;
    #[cfg(windows)]
    let name = "ellmgate-netproxy.exe";
    #[cfg(not(windows))]
    let name = "ellmgate-netproxy";
    let path = app_path.parent().ok_or_else(|| unavailable(()))?.join(name);
    #[cfg(windows)]
    let null = "NUL";
    #[cfg(not(windows))]
    let null = "/dev/null";
    let mut launch = command(&path);
    if is_loopback(destination) {
        let host = destination.host_str().ok_or_else(|| unavailable(()))?;
        let port = destination.port().ok_or_else(|| unavailable(()))?;
        launch
            .arg("--preview-loopback")
            .arg(format!("{host}:{port}"));
        if destination.scheme() == "http" && ellmgate_engine_api::launch::development_transport() {
            launch.env("ELLMGATE_ENV", "development");
        }
    } else {
        launch.arg("--internet-only");
    }
    let mut child = launch
        .args([
            "--http-listen",
            "127.0.0.1:0",
            "--socks-listen",
            "127.0.0.1:0",
            "--log-file",
            null,
            "--log-level",
            "error",
            "--parent-pid",
        ])
        .arg(std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(unavailable)?;
    let mut output = BufReader::new(child.stderr.take().ok_or_else(|| unavailable(()))?);
    let announcement = timeout(IO_TIMEOUT, read::<NetproxyAnnouncement>(&mut output, 4096))
        .await
        .map_err(unavailable)?
        .map_err(unavailable)?;
    let NetproxyAnnouncement::Listening(listeners) = announcement else {
        return Err(unavailable(()));
    };
    let address = listeners.http.parse::<SocketAddr>().map_err(unavailable)?;
    if address.ip() != Ipv4Addr::LOCALHOST || address.port() == 0 {
        return Err(unavailable(()));
    }
    tokio::spawn(async move {
        let _ = tokio::io::copy(&mut output, &mut tokio::io::sink()).await;
    });
    Ok((child, address.port()))
}

async fn write(output: &mut ChildStdin, value: &impl serde::Serialize) -> io::Result<()> {
    let mut bytes = Vec::new();
    protocol::write_message(&mut bytes, value, protocol::MAX_COMMAND)?;
    output.write_all(&bytes).await
}

async fn read<T: DeserializeOwned>(
    input: &mut (impl AsyncBufRead + Unpin),
    limit: usize,
) -> io::Result<T> {
    let mut data = Vec::new();
    loop {
        let slice = input.fill_buf().await?;
        if slice.is_empty() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let newline = slice.iter().position(|byte| *byte == b'\n');
        let size = newline.unwrap_or(slice.len());
        if size > limit.saturating_sub(data.len()) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        data.extend_from_slice(&slice[..size]);
        input.consume(size + usize::from(newline.is_some()));
        if newline.is_some() {
            return serde_json::from_slice(&data).map_err(io::Error::other);
        }
    }
}
