use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use base64::Engine as _;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Rect, State, Webview, WebviewUrl,
    webview::WebviewBuilder,
};
use tokio::sync::{Mutex, mpsc, oneshot};

use crate::{
    app_windows::MAIN_LABEL,
    chromium_preview::{
        self, Chromium, Command as ChromiumCommand, Input as ChromiumInput,
        Response as ChromiumResponse,
    },
    ipc_error::IpcError,
    project_preview_policy,
    startup::EngineSession,
};

#[cfg(target_os = "linux")]
#[path = "project_preview_linux.rs"]
mod linux;
#[cfg(windows)]
#[path = "project_preview_windows.rs"]
mod windows;

#[path = "project_preview_snapshot.rs"]
mod snapshot;

pub(crate) const LABEL_PREFIX: &str = "project-preview-";

pub(crate) fn close_with_main(app: &AppHandle) {
    for (label, preview) in app.webviews() {
        if label.starts_with(LABEL_PREFIX) {
            let _ = preview.close();
        }
    }
    if let Some(state) = app.try_state::<ProjectPreview>() {
        #[cfg(windows)]
        state.profiles.release_all();
        if state.chromium_live.load(Ordering::Acquire) {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                app.state::<ProjectPreview>().close_chromium().await;
            });
        }
    }
}

#[derive(Default)]
pub(crate) struct ProjectPreview {
    active: Mutex<Option<OpenedPreview>>,
    chromium_live: AtomicBool,
    chromium_exit_requested: AtomicBool,
    #[cfg(windows)]
    profiles: windows::PreviewProfiles,
}

impl ProjectPreview {
    async fn close_chromium(&self) {
        let mut active = self.active.lock().await;
        if active
            .as_ref()
            .is_some_and(|preview| matches!(preview.view, OpenedView::Chromium(_)))
            && let Some(preview) = active.take()
        {
            let _ = preview.view.close().await;
        }
        self.chromium_live.store(false, Ordering::Release);
    }
}

pub(crate) fn defer_exit(app: &AppHandle, code: Option<i32>) -> bool {
    let Some(state) = app.try_state::<ProjectPreview>() else {
        return false;
    };
    if state.chromium_live.load(Ordering::Acquire) {
        if !state.chromium_exit_requested.swap(true, Ordering::AcqRel) {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                app.state::<ProjectPreview>().close_chromium().await;
                app.exit(code.unwrap_or(0));
            });
        }
        return true;
    }
    #[cfg(windows)]
    return state.profiles.defer_exit(app, code);
    #[cfg(not(windows))]
    false
}

#[derive(Clone, Copy, Debug, Deserialize, specta::Type)]
pub(crate) struct ProjectPreviewBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl ProjectPreviewBounds {
    fn clamped(self, window: PhysicalSize<u32>) -> Option<Rect> {
        if self.width == 0 || self.height == 0 {
            return None;
        }
        let origin_x = i64::from(self.x);
        let origin_y = i64::from(self.y);
        let x = origin_x.clamp(0, i64::from(window.width));
        let y = origin_y.clamp(0, i64::from(window.height));
        let right = (origin_x + i64::from(self.width)).clamp(x, i64::from(window.width));
        let bottom = (origin_y + i64::from(self.height)).clamp(y, i64::from(window.height));
        (right > x && bottom > y).then(|| Rect {
            position: PhysicalPosition::new(x as i32, y as i32).into(),
            size: PhysicalSize::new((right - x) as u32, (bottom - y) as u32).into(),
        })
    }
}

struct OpenedPreview {
    session_id: String,
    view: OpenedView,
    showing: bool,
}

enum OpenedView {
    Native(Box<Webview>),
    Chromium(Box<Chromium>),
}

impl OpenedView {
    async fn close(self) -> Result<(), IpcError> {
        match self {
            Self::Native(view) => close_preview(&view),
            Self::Chromium(view) => {
                (*view).close().await;
                Ok(())
            }
        }
    }

    async fn resize(&mut self, bounds: Option<Rect>) -> Result<(), IpcError> {
        match self {
            Self::Native(view) => place_preview(view, bounds).await,
            Self::Chromium(view) => view.resize(bounds).await,
        }
    }
}

#[derive(Clone, Copy, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProjectPreviewRenderer {
    Native,
    Chromium,
}
fn close_preview(view: &Webview) -> Result<(), IpcError> {
    let app = view.app_handle();
    if app.get_webview(view.label()).is_some() {
        view.close().map_err(|_| preview_unavailable())?;
    }
    #[cfg(windows)]
    if let Some(state) = app.try_state::<ProjectPreview>() {
        state.profiles.release(view.label());
    }
    Ok(())
}

fn rejected_address() -> IpcError {
    crate::ipc_error::IpcErrorCode::PreviewAddressInvalid.into()
}

fn preview_unavailable() -> IpcError {
    crate::ipc_error::IpcErrorCode::PreviewUnavailable.into()
}

fn owner(view: &Webview) -> bool {
    view.label() == MAIN_LABEL && view.window().label() == MAIN_LABEL
}

async fn place_preview(preview: &Webview, bounds: Option<Rect>) -> Result<(), IpcError> {
    #[cfg(target_os = "linux")]
    if !linux::place(preview, bounds).await {
        return Err(preview_unavailable());
    }
    #[cfg(not(target_os = "linux"))]
    match bounds {
        Some(bounds) => {
            preview
                .set_bounds(bounds)
                .map_err(|_| preview_unavailable())?;
            preview.show().map_err(|_| preview_unavailable())?;
        }
        None => preview.hide().map_err(|_| preview_unavailable())?,
    }
    Ok(())
}

async fn create_preview(
    parent: &Webview,
    url: Url,
    bounds: Rect,
    protected: Vec<Url>,
) -> Result<Webview, IpcError> {
    let label = format!("{LABEL_PREFIX}{}", uuid::Uuid::new_v4());
    let initial_url = Url::parse("about:blank").map_err(|_| preview_unavailable())?;
    let policy = project_preview_policy::NavigationPolicy::new(url.clone(), protected);
    let navigation = policy.clone();
    let builder = WebviewBuilder::new(label, WebviewUrl::External(initial_url))
        .incognito(true)
        .devtools(false)
        .focused(false)
        .general_autofill_enabled(false)
        .zoom_hotkeys_enabled(false)
        .on_navigation(move |candidate| navigation.allows(candidate))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_download(|_, _| false);
    #[cfg(windows)]
    let (builder, profile) = {
        let profile = tempfile::Builder::new()
            .prefix("ellmgate-preview-")
            .tempdir()
            .map_err(|_| preview_unavailable())?;
        let builder = builder
            .data_directory(profile.path().to_path_buf())
            .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI");
        (builder, profile)
    };
    let preview = parent
        .window()
        .add_child(builder, bounds.position, bounds.size)
        .map_err(|_| preview_unavailable())?;

    #[cfg(windows)]
    {
        preview
            .app_handle()
            .state::<ProjectPreview>()
            .profiles
            .track(preview.label(), profile);
        if !windows::attach_document_filter(&preview, policy).await {
            let _ = close_preview(&preview);
            return Err(preview_unavailable());
        }
    }

    if place_preview(&preview, Some(bounds)).await.is_err() || preview.navigate(url).is_err() {
        let _ = close_preview(&preview);
        return Err(preview_unavailable());
    }
    Ok(preview)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn open_project_preview(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    engine: State<'_, EngineSession>,
    url: String,
    session_id: String,
    bounds: ProjectPreviewBounds,
) -> Result<ProjectPreviewRenderer, IpcError> {
    if !owner(&webview) || session_id.is_empty() || session_id.len() > 128 {
        return Err(preview_unavailable());
    }
    let url = project_preview_policy::project_preview_url(&url).ok_or_else(rejected_address)?;
    let endpoint = engine
        .ready_signal()
        .await
        .map_err(|_| preview_unavailable())?
        .map_err(|_| preview_unavailable())?;
    let endpoint = Url::parse(&endpoint.url).map_err(|_| preview_unavailable())?;
    let protected: Vec<_> = std::iter::once(endpoint)
        .chain(webview.app_handle().config().build.dev_url.clone())
        .collect();
    if !project_preview_policy::NavigationPolicy::new(url.clone(), protected.clone()).allows(&url) {
        return Err(rejected_address());
    }
    let mut active = state.active.lock().await;
    let size = webview
        .window()
        .inner_size()
        .map_err(|_| preview_unavailable())?;
    let bounds = bounds.clamped(size).ok_or_else(preview_unavailable)?;
    if let Some(previous) = active.take() {
        previous.view.close().await?;
        state.chromium_live.store(false, Ordering::Release);
    }
    let (view, renderer) = if let Some(executable) =
        chromium_preview::executable(webview.app_handle())?
    {
        state.chromium_live.store(true, Ordering::Release);
        match Chromium::start(webview.app_handle(), executable, &url, &protected, bounds).await {
            Ok(view) => (
                OpenedView::Chromium(Box::new(view)),
                ProjectPreviewRenderer::Chromium,
            ),
            Err(error) => {
                state.chromium_live.store(false, Ordering::Release);
                return Err(error);
            }
        }
    } else {
        let view = create_preview(&webview, url, bounds, protected).await?;
        (
            OpenedView::Native(Box::new(view)),
            ProjectPreviewRenderer::Native,
        )
    };
    *active = Some(OpenedPreview {
        session_id,
        view,
        showing: true,
    });
    Ok(renderer)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn resize_project_preview(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    session_id: String,
    bounds: ProjectPreviewBounds,
) -> Result<(), IpcError> {
    if !owner(&webview) {
        return Err(preview_unavailable());
    }
    let mut active = state.active.lock().await;
    if let Some(preview) = active
        .as_mut()
        .filter(|preview| preview.session_id == session_id)
    {
        let size = webview
            .window()
            .inner_size()
            .map_err(|_| preview_unavailable())?;
        let bounds = bounds.clamped(size);
        preview.view.resize(bounds).await?;
        preview.showing = bounds.is_some();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn close_project_preview(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    session_id: String,
) -> Result<(), IpcError> {
    if !owner(&webview) {
        return Err(preview_unavailable());
    }
    let mut active = state.active.lock().await;
    if active
        .as_ref()
        .is_some_and(|preview| preview.session_id == session_id)
        && let Some(preview) = active.take()
    {
        preview.view.close().await?;
        state.chromium_live.store(false, Ordering::Release);
    }
    Ok(())
}

async fn visible_preview(
    caller: &Webview,
    state: &ProjectPreview,
    session_id: &str,
) -> Result<Webview, IpcError> {
    if !owner(caller) {
        return Err(preview_unavailable());
    }
    state
        .active
        .lock()
        .await
        .as_ref()
        .filter(|preview| preview.session_id == session_id && preview.showing)
        .and_then(|preview| match &preview.view {
            OpenedView::Native(view) => Some(Webview::clone(view)),
            OpenedView::Chromium(_) => None,
        })
        .ok_or_else(preview_unavailable)
}

async fn still_visible(
    caller: &Webview,
    state: &ProjectPreview,
    session_id: &str,
    captured_view: &Webview,
    url: &Url,
) -> Result<(), IpcError> {
    let current = visible_preview(caller, state, session_id).await?;
    if current.label() != captured_view.label() || current.url().as_ref().ok() != Some(url) {
        return Err(preview_unavailable());
    }
    Ok(())
}

fn loaded_url(view: &Webview) -> Result<Url, IpcError> {
    let url = view.url().map_err(|_| preview_unavailable())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(preview_unavailable());
    }
    Ok(url)
}

async fn chromium_request(
    caller: &Webview,
    state: &ProjectPreview,
    session_id: &str,
    operation: ChromiumCommand,
) -> Result<Option<ChromiumResponse>, IpcError> {
    if !owner(caller) {
        return Err(preview_unavailable());
    }
    let mut active = state.active.lock().await;
    let Some(view) = active
        .as_mut()
        .filter(|preview| preview.session_id == session_id && preview.showing)
        .and_then(|preview| match &mut preview.view {
            OpenedView::Chromium(view) => Some(view.as_mut()),
            OpenedView::Native(_) => None,
        })
    else {
        return Ok(None);
    };
    view.request(operation).await.map(Some)
}

#[derive(Serialize, specta::Type)]
pub(crate) struct ChromiumPreviewFrame {
    sequence: u32,
    image: String,
}

fn png_data_url(encoded: String) -> Result<String, IpcError> {
    if encoded.starts_with("iVBORw0KGgo") && encoded.len() <= 8 * 1024 * 1024 {
        Ok(format!("data:image/png;base64,{encoded}"))
    } else {
        Err(preview_unavailable())
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn read_chromium_preview_frame(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    session_id: String,
    since: u32,
) -> Result<Option<ChromiumPreviewFrame>, IpcError> {
    match chromium_request(
        &webview,
        &state,
        &session_id,
        ChromiumCommand::Frame {
            since: u64::from(since),
        },
    )
    .await?
    {
        None | Some(ChromiumResponse::Unchanged) => Ok(None),
        Some(ChromiumResponse::Frame { sequence, png }) => Ok(Some(ChromiumPreviewFrame {
            sequence: u32::try_from(sequence).map_err(chromium_preview::unavailable)?,
            image: png_data_url(png)?,
        })),
        _ => Err(preview_unavailable()),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn write_chromium_preview_input(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    session_id: String,
    input: String,
) -> Result<(), IpcError> {
    if input.len() > 16 * 1024 {
        return Err(preview_unavailable());
    }
    let input: ChromiumInput =
        serde_json::from_str(&input).map_err(chromium_preview::unavailable)?;
    if !input.valid() {
        return Err(preview_unavailable());
    }
    match chromium_request(
        &webview,
        &state,
        &session_id,
        ChromiumCommand::Input { input },
    )
    .await?
    {
        None | Some(ChromiumResponse::Ok) => Ok(()),
        _ => Err(preview_unavailable()),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn open_chromium_preview_devtools(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    session_id: String,
) -> Result<(), IpcError> {
    match chromium_request(&webview, &state, &session_id, ChromiumCommand::DevTools).await? {
        Some(ChromiumResponse::Ok) => Ok(()),
        _ => Err(preview_unavailable()),
    }
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn capture_project_preview(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    session_id: String,
) -> Result<String, IpcError> {
    if let Some(response) =
        chromium_request(&webview, &state, &session_id, ChromiumCommand::Capture).await?
    {
        return match response {
            ChromiumResponse::Frame { png, .. } => png_data_url(png),
            _ => Err(preview_unavailable()),
        };
    }
    let view = visible_preview(&webview, &state, &session_id).await?;
    let url = loaded_url(&view)?;
    let (send, receive) = oneshot::channel();
    snapshot::begin_snapshot(&view, send).map_err(|_| preview_unavailable())?;
    let png = tokio::time::timeout(Duration::from_secs(8), receive)
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .filter(|bytes| bytes.len() <= 8 * 1024 * 1024 && bytes.starts_with(b"\x89PNG\r\n\x1a\n"))
        .ok_or_else(preview_unavailable)?;
    still_visible(&webview, &state, &session_id, &view, &url).await?;
    let image = base64::engine::general_purpose::STANDARD.encode(png);
    Ok(format!("data:image/png;base64,{image}"))
}

#[derive(Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectPreviewDetails {
    origin: String,
    title: String,
    ready_state: String,
    status: Option<u16>,
    elapsed_ms: Option<u32>,
    resource_count: u32,
    failed_resources: u32,
    text: String,
}

const PAGE_DETAILS: &str = r#"(() => {
    const page = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource');
    return {
        origin: '',
        title: document.title.slice(0, 200),
        readyState: document.readyState,
        status: page?.responseStatus || null,
        elapsedMs: page?.loadEventEnd && Math.round(page.loadEventEnd) || null,
        resourceCount: resources.length,
        failedResources: resources.filter((resource) => resource.responseStatus >= 400).length,
        text: document.body?.innerText?.slice(0, 3200) ?? ''
    };
})()"#;

#[tauri::command]
#[specta::specta]
pub(crate) async fn inspect_project_preview(
    webview: Webview,
    state: State<'_, ProjectPreview>,
    session_id: String,
) -> Result<ProjectPreviewDetails, IpcError> {
    if let Some(response) =
        chromium_request(&webview, &state, &session_id, ChromiumCommand::Inspect).await?
    {
        return match response {
            ChromiumResponse::Details { details } => {
                serde_json::from_value(details).map_err(chromium_preview::unavailable)
            }
            _ => Err(preview_unavailable()),
        };
    }
    let view = visible_preview(&webview, &state, &session_id).await?;
    let url = loaded_url(&view)?;
    let (send, mut receive) = mpsc::channel(1);
    view.eval_with_callback(PAGE_DETAILS, move |payload| {
        if payload.len() <= 32 * 1024 {
            let _ = send.try_send(payload);
        }
    })
    .map_err(|_| preview_unavailable())?;
    let payload = tokio::time::timeout(Duration::from_secs(5), receive.recv())
        .await
        .ok()
        .flatten()
        .ok_or_else(preview_unavailable)?;
    let mut details: ProjectPreviewDetails =
        serde_json::from_str(&payload).map_err(|_| preview_unavailable())?;
    still_visible(&webview, &state, &session_id, &view, &url).await?;
    details.origin = url.origin().ascii_serialization();
    Ok(details)
}

#[cfg(all(test, any(windows, target_os = "linux")))]
#[path = "project_preview_smoke.rs"]
mod smoke;
