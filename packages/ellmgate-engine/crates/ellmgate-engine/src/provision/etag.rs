use std::sync::Mutex;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ConfigValidator {
    pub(super) etag: String,
    pub(super) nonce: String,
}

static CONFIG_ETAG: Mutex<Option<ConfigValidator>> = Mutex::new(None);

pub(super) fn cached_config_etag() -> Option<ConfigValidator> {
    CONFIG_ETAG.lock().ok().and_then(|guard| guard.clone())
}

pub(super) fn store_config_etag(etag: Option<ConfigValidator>) {
    if let Ok(mut guard) = CONFIG_ETAG.lock() {
        *guard = etag;
    }
}

pub(crate) fn forget_config_etag() {
    store_config_etag(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_config_etag_round_trips_and_is_forgotten() {
        store_config_etag(None);
        assert_eq!(cached_config_etag(), None);
        let first = ConfigValidator {
            etag: "etag-1".into(),
            nonce: "nonce-1".into(),
        };
        let second = ConfigValidator {
            etag: "etag-2".into(),
            nonce: "nonce-2".into(),
        };
        store_config_etag(Some(first.clone()));
        assert_eq!(cached_config_etag(), Some(first));
        store_config_etag(Some(second.clone()));
        assert_eq!(cached_config_etag(), Some(second));
        forget_config_etag();
        assert_eq!(cached_config_etag(), None);
    }
}
