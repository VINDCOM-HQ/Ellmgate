use tauri_plugin_window_state::StateFlags;

pub const SETTINGS_STORE: &str = "ellmgate.settings.dat";
pub const DEFAULT_SERVER_URL_KEY: &str = "defaultServerUrl";
pub const UPDATER_ENABLED: bool = false;
pub const MAX_LOG_ENTRIES: usize = 200;

pub fn window_state_flags() -> StateFlags {
    StateFlags::all() - StateFlags::DECORATIONS - StateFlags::VISIBLE - StateFlags::FULLSCREEN
}
