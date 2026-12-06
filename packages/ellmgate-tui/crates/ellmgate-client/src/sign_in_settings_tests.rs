use crate::Client;
use crate::client::EngineError;
use crate::test_http::{one_shot, within};
use ellmgate_engine_api::enrollment::SignInProvider;

const SETTINGS: &str = r#"{"consoleUrl":"https://console.example.com","edition":"enterprise","provider":"google","issuer":"https://accounts.google.com","clientIds":{"desktop":"agent-app","tui":"agent-app","vscode":"agent-app"},"scopes":["openid","profile","email"],"apiAudience":"ellmgate-gateway","tokenExchange":{"tokenEndpoint":"https://console.example.com/api/oidc/token","subjectTokenType":"urn:ietf:params:oauth:token-type:id_token"}}"#;

#[tokio::test]
async fn the_verified_sign_in_settings_are_read_from_the_engine() {
    let (url, task) = one_shot(
        200,
        "",
        Box::leak(format!(r#"{{"data":{SETTINGS}}}"#).into_boxed_str()),
    )
    .await;
    let settings = within(Client::new(url).sign_in_settings())
        .await
        .expect("settings");
    assert_eq!(settings.provider, SignInProvider::Google);
    assert_eq!(settings.client_ids.tui, "agent-app");
    assert_eq!(
        settings
            .token_exchange
            .map(|exchange| exchange.token_endpoint),
        Some(String::from("https://console.example.com/api/oidc/token"))
    );
    let request = within(task).await.expect("request");
    assert!(request.starts_with("GET /api/v1/sign-in/settings "));
}

#[tokio::test]
async fn an_engine_refusal_keeps_its_code() {
    let (url, _task) = one_shot(
        403,
        "",
        r#"{"error":{"code":"enrolled_device_required","message":"x","status":403}}"#,
    )
    .await;
    let error = within(Client::new(url).sign_in_settings())
        .await
        .expect_err("refused");
    assert_eq!(
        error
            .downcast_ref::<EngineError>()
            .map(|refusal| refusal.code.as_str()),
        Some("enrolled_device_required")
    );
}
