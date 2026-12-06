use std::sync::{PoisonError, RwLock};

static HOST_INSTRUCTIONS: RwLock<Option<String>> = RwLock::new(None);

pub fn publish(text: Option<String>) {
    let next = text.filter(|text| !text.trim().is_empty());
    *HOST_INSTRUCTIONS
        .write()
        .unwrap_or_else(PoisonError::into_inner) = next;
}

pub(crate) fn current() -> Option<String> {
    HOST_INSTRUCTIONS
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

#[cfg(test)]
pub(crate) fn test_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn published_text_is_held_in_memory_and_blank_text_clears_it() {
        let _guard = test_lock();
        publish(Some(String::from("listing")));
        assert_eq!(current().as_deref(), Some("listing"));
        publish(Some(String::from("  \n")));
        assert_eq!(current(), None);
        publish(Some(String::from("again")));
        publish(None);
        assert_eq!(current(), None);
    }
}
