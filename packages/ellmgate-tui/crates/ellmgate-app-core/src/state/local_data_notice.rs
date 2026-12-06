use ellmgate_engine_api::recovery_notice::RecoveryNotice;

use super::AppState;

const LOCAL_DATA_NOTICE_KEY: &str = "local-data-set-aside";

fn notice_key(notice: &RecoveryNotice) -> String {
    format!(
        "{LOCAL_DATA_NOTICE_KEY}:{:?}:{:?}:{}",
        notice.store,
        notice.reason,
        notice.recovered_at.as_millis()
    )
}

impl AppState {
    pub fn show_local_data_notice(&mut self, notices: &[RecoveryNotice]) {
        let fresh: Vec<&RecoveryNotice> = notices
            .iter()
            .filter(|notice| self.notified_ids.insert(notice_key(notice)))
            .collect();
        let mut messages: Vec<&str> = fresh.iter().map(|notice| notice.message.as_str()).collect();
        messages.sort_unstable();
        messages.dedup();
        for text in messages {
            self.notify(text);
            self.toast(text);
        }
    }
}

#[cfg(test)]
#[path = "local_data_notice_tests.rs"]
mod tests;
