use ellmgate_engine_api::enrollment::SignInSettings;
use tauri::AppHandle;

use crate::enrollment::{engine_client, ready_endpoint};
use crate::remote_url::read_capped;
use crate::sign_in::SignInFailure;

const SETTINGS_PATH: &str = "/api/v1/sign-in/settings";
const MAX_SETTINGS_BYTES: usize = 32 * 1024;

fn refusal_code(body: &str) -> String {
    ellmgate_engine_api::errors::ErrorResponse::decode(body.as_bytes())
        .map(|response| response.code().to_string())
        .unwrap_or_default()
}

pub(crate) fn settings_reply(status: u16, body: &str) -> Result<SignInSettings, SignInFailure> {
    match (status, refusal_code(body).as_str()) {
        (200, _) => serde_json::from_str::<ellmgate_engine_api::Data<SignInSettings>>(body)
            .map(ellmgate_engine_api::Data::into_inner)
            .map_err(|_| SignInFailure::EngineUnavailable),
        (_, "client_api_unsupported" | "engine_update_required") => {
            Err(SignInFailure::EngineUnavailable)
        }
        (403, "enrolled_device_required") => Err(SignInFailure::NoConsole),
        (_, code) => Err(
            crate::sign_in::console_refusal::console_refusal(code).unwrap_or(match status {
                502 | 503 => SignInFailure::Unreachable,
                _ => SignInFailure::EngineUnavailable,
            }),
        ),
    }
}

pub(crate) async fn fetch(app: &AppHandle) -> Result<SignInSettings, SignInFailure> {
    let endpoint = ready_endpoint(app)
        .await
        .map_err(|_| SignInFailure::EngineUnavailable)?;
    let client = engine_client().map_err(|_| SignInFailure::EngineUnavailable)?;
    let response = endpoint
        .request(&client, reqwest::Method::GET, SETTINGS_PATH)
        .map_err(|_| SignInFailure::EngineUnavailable)?
        .send()
        .await
        .map_err(|_| SignInFailure::EngineUnavailable)?;
    let status = response.status().as_u16();
    let body = read_capped(response, MAX_SETTINGS_BYTES)
        .await
        .map_err(|_| SignInFailure::EngineUnavailable)?;
    settings_reply(status, &body)
}
