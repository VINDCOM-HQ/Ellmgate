use super::client::{ConsoleReply, ConsoleRequest, EnrollError, post_json};
use super::schema::user_key::RegisterRequest;

pub(crate) const REGISTER_PATH: &str = "/api/v1/device/user-keys";
pub(crate) const RELINQUISH_PATH: &str = "/api/v1/device/user-key-relinquishments";
const USER_KEY_BLOCKED: &str = "user_key_blocked";
const USER_KEY_CAP_REACHED: &str = "user_key_cap_reached";
const USER_NOT_PROVISIONED: &str = "user_not_provisioned";
const IDP_REFUSED_BODY: &[u8] = br#"{"reason":"idp_refused"}"#;
const EMPTY_BODY: &[u8] = b"{}";

#[derive(Debug)]
pub(in crate::enrollment) enum RegisterReply {
    Registered(ConsoleReply),
    Notice(ConsoleReply),
    Blocked,
    CapReached,
    Refused,
    Unavailable,
}

pub(in crate::enrollment) fn classify_register(reply: ConsoleReply) -> RegisterReply {
    let code = super::client::body_code(&reply.body);
    match (reply.status, code.as_deref()) {
        (200, _) => RegisterReply::Registered(reply),
        (403, Some(USER_KEY_BLOCKED)) => RegisterReply::Blocked,
        (403, _) if reply.header.is_some() => RegisterReply::Notice(reply),
        (409, Some(USER_KEY_CAP_REACHED)) => RegisterReply::CapReached,
        (404, Some(USER_NOT_PROVISIONED)) => RegisterReply::Refused,
        (429 | 500..=599, _) => RegisterReply::Unavailable,
        _ => RegisterReply::Refused,
    }
}

pub(in crate::enrollment) async fn register(
    http: &reqwest::Client,
    console_url: &str,
    bearer: &str,
    request: &RegisterRequest,
) -> RegisterReply {
    let Ok(body) = serde_json::to_vec(request) else {
        return RegisterReply::Refused;
    };
    match post_json(
        http,
        ConsoleRequest {
            console_url,
            path: REGISTER_PATH,
            headers: &[],
            bearer: Some(bearer),
            body,
        },
    )
    .await
    {
        Ok(reply) => classify_register(reply),
        Err(EnrollError::Unavailable { .. }) => RegisterReply::Unavailable,
        Err(_) => RegisterReply::Refused,
    }
}

pub(in crate::enrollment) async fn relinquish(
    http: &reqwest::Client,
    console_url: &str,
    headers: &[(&'static str, String)],
    idp_refused: bool,
) -> bool {
    let body = if idp_refused {
        IDP_REFUSED_BODY
    } else {
        EMPTY_BODY
    };
    post_json(
        http,
        ConsoleRequest {
            console_url,
            path: RELINQUISH_PATH,
            headers,
            bearer: None,
            body: body.to_vec(),
        },
    )
    .await
    .is_ok_and(|reply| reply.status == 200)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(status: u16, body: &str, signed: bool) -> ConsoleReply {
        ConsoleReply {
            status,
            header: signed.then(|| String::from("a.b")),
            body: body.to_string(),
        }
    }

    #[test]
    fn registration_replies_are_classified_by_status_and_code() {
        assert!(matches!(
            classify_register(reply(200, "{}", true)),
            RegisterReply::Registered(_)
        ));
        assert!(matches!(
            classify_register(reply(
                403,
                r#"{"error":{"code":"user_key_blocked","message":"x","status":403}}"#,
                false
            )),
            RegisterReply::Blocked
        ));
        assert!(matches!(
            classify_register(reply(403, r#"{"v":2}"#, true)),
            RegisterReply::Notice(_)
        ));
        assert!(matches!(
            classify_register(reply(
                403,
                r#"{"error":{"code":"account_suspended","message":"x","status":403}}"#,
                false
            )),
            RegisterReply::Refused
        ));
        assert!(matches!(
            classify_register(reply(
                409,
                r#"{"error":{"code":"user_key_cap_reached","message":"x","status":409}}"#,
                false
            )),
            RegisterReply::CapReached
        ));
        for status in [404, 405] {
            assert!(matches!(
                classify_register(reply(status, "Not Found", false)),
                RegisterReply::Refused
            ));
        }
        assert!(matches!(
            classify_register(reply(
                404,
                r#"{"error":{"code":"user_not_provisioned","message":"x","status":404}}"#,
                false
            )),
            RegisterReply::Refused
        ));
        for status in [429, 503] {
            assert!(matches!(
                classify_register(reply(status, "{}", false)),
                RegisterReply::Unavailable
            ));
        }
        assert!(matches!(
            classify_register(reply(
                401,
                r#"{"error":{"code":"user_key_failed","message":"x","status":401}}"#,
                false
            )),
            RegisterReply::Refused
        ));
    }
}
