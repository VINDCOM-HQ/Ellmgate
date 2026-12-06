use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::bundle::Bundle;

pub(crate) const PREVIEW_TTL: Duration = Duration::from_secs(5 * 60);
const MAX_PREVIEWS: usize = 32;

#[derive(Clone)]
pub(crate) struct Preview {
    pub session_id: String,
    pub bundle: Bundle,
    created: Instant,
}

fn store() -> &'static Mutex<HashMap<String, Preview>> {
    static STORE: OnceLock<Mutex<HashMap<String, Preview>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn new_id() -> Option<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(hex::encode(bytes))
}

fn prune(map: &mut HashMap<String, Preview>, now: Instant) {
    map.retain(|_, preview| now.duration_since(preview.created) < PREVIEW_TTL);
    while map.len() >= MAX_PREVIEWS {
        let oldest = map
            .iter()
            .min_by_key(|(_, preview)| preview.created)
            .map(|(id, _)| id.clone());
        match oldest {
            Some(id) => {
                map.remove(&id);
            }
            None => break,
        }
    }
}

pub(crate) fn insert(session_id: &str, bundle: Bundle) -> Option<String> {
    let id = new_id()?;
    let now = Instant::now();
    let mut map = store().lock().ok()?;
    prune(&mut map, now);
    map.insert(
        id.clone(),
        Preview {
            session_id: session_id.to_string(),
            bundle,
            created: now,
        },
    );
    Some(id)
}

pub(crate) fn get(id: &str, session_id: &str) -> Option<Preview> {
    let now = Instant::now();
    let map = store().lock().ok()?;
    map.get(id)
        .filter(|preview| now.duration_since(preview.created) < PREVIEW_TTL)
        .filter(|preview| preview.session_id == session_id)
        .cloned()
}

pub(crate) fn remove(id: &str) {
    if let Ok(mut map) = store().lock() {
        map.remove(id);
    }
}

pub(crate) fn is_valid_id(id: &str) -> bool {
    id.len() == 32 && id.chars().all(|c| c.is_ascii_hexdigit())
}
