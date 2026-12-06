use anyhow::Result;
use ellmgate_engine_api::recovery_notice::RecoveryNotice;

use super::Client;
use super::call::decode;

const CLAIMS_PATH: &str = "/recovery-notices/claims";

impl Client {
    pub async fn claim_recovery_notices(&self) -> Result<Vec<RecoveryNotice>> {
        decode(
            self.request(reqwest::Method::POST, CLAIMS_PATH),
            "claimRecoveryNotices",
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use ellmgate_engine_api::recovery_notice::{RecoveredStore, RecoveryNoticeReason};

    use crate::test_http::{one_shot, within};

    #[tokio::test]
    async fn a_claim_posts_once_and_reads_the_notices() {
        let (url, task) = one_shot(
            200,
            "",
            r#"{"data":[{"store":"config_trust","reason":"key_missing","recoveredAt":"2026-11-23T04:12:09.000Z","message":"Local data on this device could not be opened and was set aside; sign in or enrol again."}]}"#,
        )
        .await;
        let client = crate::Client::new(url).with_basic_auth("ellmgate", "secret");
        let notices = within(client.claim_recovery_notices())
            .await
            .expect("claimed");
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].store, RecoveredStore::ConfigTrust);
        assert_eq!(notices[0].reason, RecoveryNoticeReason::KeyMissing);
        let request = within(task).await.expect("request");
        assert!(request.starts_with("POST /api/v1/recovery-notices/claims "));
        assert!(request.contains("x-ellmgate-client: tui/"));
    }

    #[tokio::test]
    async fn a_refused_claim_is_an_error_not_an_empty_list() {
        let (url, _task) = one_shot(
            500,
            "",
            r#"{"error":{"code":"internal_error","message":"Internal error","status":500}}"#,
        )
        .await;
        assert!(
            within(crate::Client::new(url).claim_recovery_notices())
                .await
                .is_err()
        );
    }
}
