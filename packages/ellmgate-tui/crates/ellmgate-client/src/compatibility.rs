use anyhow::Result;
use ellmgate_engine_api::EngineVersionInfo;
use ellmgate_engine_api::handshake::HandshakeRefusal;
use ellmgate_engine_api::version::{API_VERSION, PRODUCT_NAME};

use crate::client::{Client, EngineError, EngineIncompatible};

const NOT_FOUND: u16 = 404;

pub fn compatibility_of(info: &EngineVersionInfo, revision: u32) -> Result<(), EngineIncompatible> {
    if info.product != PRODUCT_NAME || !info.client_api.contains(API_VERSION) {
        return Err(EngineIncompatible(HandshakeRefusal::ClientApiUnsupported));
    }
    if info.api.version != API_VERSION || info.api.revision < revision {
        return Err(EngineIncompatible(HandshakeRefusal::EngineUpdateRequired));
    }
    Ok(())
}

fn incompatible_reply(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<EngineError>()
        .is_some_and(|refusal| refusal.status == NOT_FOUND)
}

impl Client {
    pub async fn check_compatible(&self) -> Result<EngineVersionInfo> {
        let info = match self.engine_version().await {
            Ok(info) => info,
            Err(error) if incompatible_reply(&error) => {
                return Err(anyhow::Error::new(EngineIncompatible(
                    HandshakeRefusal::EngineUpdateRequired,
                )));
            }
            Err(error) => return Err(error),
        };
        compatibility_of(&info, ellmgate_product_version::API_REVISION)?;
        Ok(info)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_http::{one_shot, within};

    const STABLE: &str = r#"{"product":"ellmgate","version":"0.1.0","edition":"community","build":{"channel":"stable"},"api":{"version":1,"revision":1},"clientApi":{"min":1,"max":1}}"#;

    fn info(json: &str) -> EngineVersionInfo {
        serde_json::from_str(json).expect("version info")
    }

    #[test]
    fn the_recorded_stable_engine_is_compatible() {
        assert_eq!(compatibility_of(&info(STABLE), 1), Ok(()));
    }

    #[test]
    fn an_older_engine_revision_asks_for_an_update() {
        assert_eq!(
            compatibility_of(&info(STABLE), 2),
            Err(EngineIncompatible(HandshakeRefusal::EngineUpdateRequired))
        );
        let other = STABLE.replace("\"ellmgate\"", "\"other\"");
        assert_eq!(
            compatibility_of(&info(&other), 1),
            Err(EngineIncompatible(HandshakeRefusal::ClientApiUnsupported))
        );
    }

    #[tokio::test]
    async fn the_version_probe_sends_the_client_header() {
        let (url, task) = one_shot(
            200,
            "",
            Box::leak(format!(r#"{{"data":{STABLE}}}"#).into_boxed_str()),
        )
        .await;
        let checked = within(Client::new(url).check_compatible())
            .await
            .expect("ok");
        assert_eq!(checked.version, "0.1.0");
        let request = within(task).await.expect("request");
        assert!(request.starts_with("GET /api/v1/system/version "));
        let header = format!(
            "x-ellmgate-client: tui/{}; api=1; rev={}",
            ellmgate_product_version::current(),
            ellmgate_product_version::API_REVISION
        );
        assert!(request.contains(&header), "{request}");
    }

    #[tokio::test]
    async fn an_engine_that_refuses_the_client_asks_for_an_update() {
        let (url, _task) = one_shot(
            409,
            "x-ellmgate-error-code: client_api_unsupported\r\n",
            r#"{"error":{"code":"client_api_unsupported","message":"Update the Ellmgate extension","status":409}}"#,
        )
        .await;
        let error = within(Client::new(url).check_compatible())
            .await
            .expect_err("refused");
        assert_eq!(error.to_string(), "Update Ellmgate on this device");
    }

    #[tokio::test]
    async fn an_engine_without_api_v1_asks_for_an_update() {
        let (url, _task) = one_shot(404, "", "Not Found").await;
        let error = within(Client::new(url).check_compatible())
            .await
            .expect_err("refused");
        assert!(error.downcast_ref::<EngineIncompatible>().is_some());
    }
}
