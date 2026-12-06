use std::{sync::Arc, time::Duration};

use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_window_state::AppHandleExt;
use tokio::sync::Notify;

use crate::constants::{UPDATER_ENABLED, window_state_flags};

pub(crate) const MAIN_LABEL: &str = "main";

#[derive(Debug)]
pub(crate) enum MainWindowError {
    WebviewRefused,
    Tauri(tauri::Error),
}

impl std::fmt::Display for MainWindowError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::WebviewRefused => formatter.write_str(
                "the web view sandbox is unavailable on this host, so the main window stays closed",
            ),
            Self::Tauri(failure) => failure.fmt(formatter),
        }
    }
}

impl From<tauri::Error> for MainWindowError {
    fn from(failure: tauri::Error) -> Self {
        Self::Tauri(failure)
    }
}

const STATE_SAVE_SETTLE: Duration = Duration::from_millis(200);

fn main_window_title() -> String {
    std::env::var("ELLMGATE_APP_TITLE").unwrap_or_else(|_| String::from("Ellmgate"))
}

fn bridge_bootstrap_script() -> String {
    format!(
        "window.__ELLMGATE__ = Object.assign(window.__ELLMGATE__ || {{}}, {{ updaterEnabled: {UPDATER_ENABLED} }});"
    )
}

#[cfg(windows)]
fn webview_profile_folder(app: &AppHandle) -> Option<std::path::PathBuf> {
    let product = app
        .config()
        .product_name
        .clone()
        .unwrap_or_else(|| String::from("Ellmgate"));
    match app.path().config_dir() {
        Ok(base) => Some(base.join(product)),
        Err(failure) => {
            tracing::warn!("[window] no webview profile folder: {failure}");
            None
        }
    }
}

fn with_platform_chrome<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    app: &AppHandle,
) -> WebviewWindowBuilder<'a, R, M> {
    let builder = builder.decorations(!cfg!(windows));

    #[cfg(windows)]
    let builder = builder.shadow(true).on_page_load(|webview, payload| {
        if payload.event() == tauri::webview::PageLoadEvent::Started {
            crate::window_chrome::hide_snap_target(webview.app_handle());
        }
    });

    #[cfg(windows)]
    let builder = {
        let builder = builder.additional_browser_args(
            "--proxy-bypass-list=<-loopback> --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
        );
        match webview_profile_folder(app) {
            Some(folder) => builder.data_directory(folder),
            None => builder,
        }
    };

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(12.0, 18.0));

    #[cfg(not(windows))]
    let _ = app;

    builder
}

fn persist_geometry_when_settled(app: &AppHandle, window: &WebviewWindow) {
    let pending = Arc::new(Notify::new());
    let signal = Arc::clone(&pending);
    window.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)
        ) {
            signal.notify_one();
        }
    });

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            pending.notified().await;
            tokio::time::sleep(STATE_SAVE_SETTLE).await;
            let saver = app.clone();
            if let Err(failure) = app.run_on_main_thread(move || {
                if let Err(failure) = saver.save_window_state(window_state_flags()) {
                    tracing::warn!("[window] could not save the window layout: {failure}");
                }
            }) {
                tracing::warn!("[window] could not schedule a layout save: {failure}");
            }
        }
    });
}

pub(crate) fn open_main_window(app: &AppHandle) -> Result<WebviewWindow, MainWindowError> {
    if let Some(existing) = app.get_webview_window(MAIN_LABEL) {
        return Ok(existing);
    }
    if app
        .try_state::<crate::webview_sandbox::WebviewRefused>()
        .is_some()
    {
        return Err(MainWindowError::WebviewRefused);
    }
    let builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::App("/".into()));
    let window = with_platform_chrome(builder, app)
        .title(main_window_title())
        .resizable(true)
        .disable_drag_drop_handler()
        .zoom_hotkeys_enabled(false)
        .inner_size(1280.0, 720.0)
        .min_inner_size(960.0, 600.0)
        .center()
        .visible(true)
        .initialization_script(bridge_bootstrap_script())
        .build()?;
    #[cfg(target_os = "linux")]
    crate::webview_sandbox::confirm_enforced(app, &window);
    persist_geometry_when_settled(app, &window);
    Ok(window)
}

pub(crate) fn bring_main_window_forward(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bridge_script_keeps_existing_bridge_fields() {
        let script = bridge_bootstrap_script();
        assert!(
            script.starts_with("window.__ELLMGATE__ = Object.assign(window.__ELLMGATE__ || {}")
        );
        assert!(script.contains(&format!("updaterEnabled: {UPDATER_ENABLED}")));
    }

    #[test]
    fn the_main_window_label_matches_the_capability_file() {
        assert_eq!(MAIN_LABEL, "main");
    }
}
