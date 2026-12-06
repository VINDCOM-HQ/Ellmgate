use crate::ipc_error::{IpcError, IpcErrorCode};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Theme, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::app_windows::{MAIN_LABEL, open_main_window};

const TRAY_ICON_LIGHT_MODE_BYTES: &[u8] = include_bytes!("../icons/tray-icon-light-mode.png");
const TRAY_ICON_DARK_MODE_BYTES: &[u8] = include_bytes!("../icons/tray-icon-dark-mode.png");

fn tray_icon_bytes_for_theme(theme: Theme) -> &'static [u8] {
    match theme {
        Theme::Dark => TRAY_ICON_DARK_MODE_BYTES,
        _ => TRAY_ICON_LIGHT_MODE_BYTES,
    }
}

pub const QUICK_LAUNCH_SHORTCUT: &str = "CmdOrCtrl+Shift+Space";

pub fn show_and_focus(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN_LABEL) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    } else if let Err(e) = open_main_window(app) {
        tracing::error!("quick-launch: failed to create main window: {e}");
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN_LABEL) {
        let visible = w.is_visible().unwrap_or(false);
        let minimized = w.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = w.hide();
        } else {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    } else {
        show_and_focus(app);
    }
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "tray_show", "Show Ellmgate", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "tray_hide", "Hide", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "tray_quit", "Quit Ellmgate", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &hide, &sep, &quit])?;

    let mut tray = TrayIconBuilder::with_id("ellmgate-tray")
        .tooltip("Ellmgate")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "linux"))
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_show" => show_and_focus(app),
            "tray_hide" => {
                if let Some(w) = app.get_webview_window(MAIN_LABEL) {
                    let _ = w.hide();
                }
            }
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    let main_window = app.get_webview_window(MAIN_LABEL);
    let initial_theme = main_window
        .as_ref()
        .and_then(|w| w.theme().ok())
        .unwrap_or(Theme::Light);

    match Image::from_bytes(tray_icon_bytes_for_theme(initial_theme)) {
        Ok(icon) => tray = tray.icon(icon),
        Err(e) => tracing::warn!("failed to decode tray icon: {e}"),
    }

    let tray_icon = tray.build(app)?;

    if let Some(window) = main_window {
        let tray_icon = tray_icon.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::ThemeChanged(theme) = event {
                match Image::from_bytes(tray_icon_bytes_for_theme(*theme)) {
                    Ok(icon) => {
                        if let Err(e) = tray_icon.set_icon(Some(icon)) {
                            tracing::warn!("failed to update tray icon for theme change: {e}");
                        }
                    }
                    Err(e) => tracing::warn!("failed to decode tray icon: {e}"),
                }
            }
        });
    }

    Ok(())
}

pub fn setup_global_shortcut(app: &AppHandle) {
    if let Err(e) =
        app.global_shortcut()
            .on_shortcut(QUICK_LAUNCH_SHORTCUT, |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    show_and_focus(app);
                }
            })
    {
        tracing::warn!("failed to register quick-launch shortcut: {e}");
    }
}

#[tauri::command]
#[specta::specta]
pub fn autostart_enable(app: AppHandle) -> Result<(), IpcError> {
    app.autolaunch()
        .enable()
        .map_err(IpcError::because(IpcErrorCode::AutostartUnavailable))
}

#[tauri::command]
#[specta::specta]
pub fn autostart_disable(app: AppHandle) -> Result<(), IpcError> {
    app.autolaunch()
        .disable()
        .map_err(IpcError::because(IpcErrorCode::AutostartUnavailable))
}

#[tauri::command]
#[specta::specta]
pub fn autostart_is_enabled(app: AppHandle) -> Result<bool, IpcError> {
    app.autolaunch()
        .is_enabled()
        .map_err(IpcError::because(IpcErrorCode::AutostartUnavailable))
}

#[tauri::command]
#[specta::specta]
pub fn set_always_on_top(app: AppHandle, enabled: bool) -> Result<bool, IpcError> {
    let w = app
        .get_webview_window(MAIN_LABEL)
        .ok_or(IpcError::new(IpcErrorCode::WindowUnavailable))?;
    w.set_always_on_top(enabled)
        .map_err(IpcError::because(IpcErrorCode::WindowUnavailable))?;
    Ok(enabled)
}
