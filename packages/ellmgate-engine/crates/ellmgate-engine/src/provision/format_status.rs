use std::sync::atomic::{AtomicBool, Ordering};

pub const CONFIG_FORMAT_UNSUPPORTED: &str = "config_format_unsupported";

static UNSUPPORTED: AtomicBool = AtomicBool::new(false);

pub fn config_format_status() -> Option<&'static str> {
    UNSUPPORTED
        .load(Ordering::SeqCst)
        .then_some(CONFIG_FORMAT_UNSUPPORTED)
}

pub(crate) fn mark_format_unsupported() {
    UNSUPPORTED.store(true, Ordering::SeqCst);
}

pub(crate) fn mark_format_supported() {
    UNSUPPORTED.store(false, Ordering::SeqCst);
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
        mark_format_supported();
        assert_eq!(config_format_status(), None);
    }
}
