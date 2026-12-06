use std::sync::Mutex;

static CONFIG_ETAG: Mutex<Option<String>> = Mutex::new(None);

pub(super) fn cached_config_etag() -> Option<String> {
    CONFIG_ETAG.lock().ok().and_then(|guard| guard.clone())
}

pub(super) fn store_config_etag(etag: Option<String>) {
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
        store_config_etag(Some(String::from("etag-1")));
        assert_eq!(cached_config_etag(), Some(String::from("etag-1")));
        store_config_etag(Some(String::from("etag-2")));
        assert_eq!(cached_config_etag(), Some(String::from("etag-2")));
        forget_config_etag();
        assert_eq!(cached_config_etag(), None);
    }
}
