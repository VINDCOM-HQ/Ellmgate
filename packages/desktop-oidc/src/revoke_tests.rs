use super::*;

fn run<T>(work: impl std::future::Future<Output = T>) -> Option<T> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()
        .map(|runtime| runtime.block_on(work))
}

#[test]
fn the_form_names_the_refresh_token_and_the_public_client() {
    assert_eq!(
        revocation_form("ellmgate-tui", "refresh-value"),
        [
            ("token", "refresh-value"),
            ("token_type_hint", "refresh_token"),
            ("client_id", "ellmgate-tui"),
        ]
    );
}

#[test]
fn an_empty_refresh_token_is_never_sent() {
    assert_eq!(
        run(revoke_at(
            "https://console.example/api/oidc/revoke",
            "ellmgate-tui",
            ""
        )),
        Some(Revocation::NotOffered)
    );
}

#[test]
fn a_plain_http_endpoint_off_the_device_is_refused_before_sending() {
    assert_eq!(
        run(revoke_at(
            "http://console.example/api/oidc/revoke",
            "ellmgate-tui",
            "refresh-value"
        )),
        Some(Revocation::Failed)
    );
}

#[test]
fn discovery_keeps_a_secure_revocation_endpoint_and_drops_an_insecure_one() {
    let secure = discovery::parse_document(
        r#"{"authorization_endpoint":"https://idp.example/auth","token_endpoint":"https://idp.example/token","revocation_endpoint":"https://idp.example/revoke"}"#,
        false,
    );
    assert_eq!(
        secure.map(|found| found.revocation_endpoint),
        Ok(Some(String::from("https://idp.example/revoke")))
    );
    let insecure = discovery::parse_document(
        r#"{"authorization_endpoint":"https://idp.example/auth","token_endpoint":"https://idp.example/token","revocation_endpoint":"http://idp.example/revoke"}"#,
        false,
    );
    assert_eq!(insecure.map(|found| found.revocation_endpoint), Ok(None));
    let absent = discovery::parse_document(
        r#"{"authorization_endpoint":"https://idp.example/auth","token_endpoint":"https://idp.example/token"}"#,
        false,
    );
    assert_eq!(absent.map(|found| found.revocation_endpoint), Ok(None));
}
