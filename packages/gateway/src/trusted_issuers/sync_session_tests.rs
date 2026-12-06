use super::*;
use crate::session_policy::SessionPolicy;

#[tokio::test]
async fn a_changed_session_policy_is_installed_with_its_document() {
    let key = test_key("local-1");
    let with_policy = |hours: u32| {
        let mut body = document(revision('a'), vec![local_issuer(&key.jwk, None)]);
        body["sessionPolicy"] = json!({ "absoluteTimeoutHours": hours });
        body
    };
    let source = ScriptedSource::new(vec![
        Ok(document(revision('a'), vec![local_issuer(&key.jwk, None)])),
        Ok(with_policy(8)),
        Ok(with_policy(0)),
    ]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    assert_eq!(verifier.session_policy(), SessionPolicy::default());
    sync.sync_once().await.expect("second");
    assert_eq!(
        verifier.session_policy(),
        SessionPolicy::from_hours(Some(8))
    );
    sync.sync_once().await.expect("third");
    assert_eq!(verifier.session_policy().absolute(), None);
}

#[tokio::test]
async fn the_issuer_auth_time_requirement_is_installed_from_the_document() {
    let key = test_key("local-1");
    let mut required = local_issuer(&key.jwk, None);
    required["requireAuthTime"] = json!(true);
    let source = ScriptedSource::new(vec![
        Ok(document(revision('a'), vec![local_issuer(&key.jwk, None)])),
        Ok(document(revision('b'), vec![required])),
    ]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    let token = claims(LOCAL, "ellmgate-gateway", "ellmgate-tui", TENANT);
    let verified = verifier
        .verify(&mint(&key, &token))
        .await
        .expect("verified");
    assert!(!verified.require_auth_time);
    sync.sync_once().await.expect("second");
    let verified = verifier
        .verify(&mint(&key, &token))
        .await
        .expect("verified");
    assert!(verified.require_auth_time);
}
