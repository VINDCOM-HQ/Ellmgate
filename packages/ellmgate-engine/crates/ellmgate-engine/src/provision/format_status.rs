use std::sync::atomic::{AtomicU8, Ordering};

pub const CONFIG_FORMAT_UNSUPPORTED: &str = "config_format_unsupported";
pub const ENGINE_UPDATE_REQUIRED: &str = "engine_update_required";

const SUPPORTED: u8 = 0;
const UNSUPPORTED: u8 = 1;
const UPDATE_REQUIRED: u8 = 2;

static STATUS: AtomicU8 = AtomicU8::new(SUPPORTED);

pub fn config_format_status() -> Option<&'static str> {
    match STATUS.load(Ordering::SeqCst) {
        UNSUPPORTED => Some(CONFIG_FORMAT_UNSUPPORTED),
        UPDATE_REQUIRED => Some(ENGINE_UPDATE_REQUIRED),
        _ => None,
    }
}

pub(crate) fn mark_format_unsupported() {
    STATUS.store(UNSUPPORTED, Ordering::SeqCst);
}

pub(crate) fn mark_engine_update_required() {
    STATUS.store(UPDATE_REQUIRED, Ordering::SeqCst);
}

pub(crate) fn mark_format_supported() {
    STATUS.store(SUPPORTED, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_status_reports_an_unsupported_format_until_a_supported_one_arrives() {
        mark_format_supported();
        assert_eq!(config_format_status(), None);
        mark_format_unsupported();
        assert_eq!(config_format_status(), Some("config_format_unsupported"));
        mark_engine_update_required();
        assert_eq!(config_format_status(), Some("engine_update_required"));
        mark_format_supported();
        assert_eq!(config_format_status(), None);
    }
}
