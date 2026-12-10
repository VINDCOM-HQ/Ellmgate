use ellmgate_engine_api::enrollment::{
    EnrollmentCompletionRequest, EnrollmentConfirmed, EnrollmentLinkStart, EnrollmentPrepared,
    EnrollmentSource, EnrollmentStartRequest, EnrollmentState, EnrollmentStatus,
    EnrollmentTokenStart, EnrollmentUnenrolled, UserKeyBinding, UserKeyState,
};
use ellmgate_engine_api::{Data, ErrorResponse};
use futures_util::StreamExt;
use serde::de::DeserializeOwned;

const ENROLLMENT_PATH: &str = "/device-enrollment";
const AUTHORIZATIONS_PATH: &str = "/device-enrollment/authorizations";
const CREDENTIAL_PATH: &str = "/device-enrollment/credential";
const MAX_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_TEXT_LEN: usize = 260;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EnrollmentError {
    pub status: u16,
    pub code: String,
    pub retry_after: Option<u64>,
}

impl EnrollmentError {
    fn transport() -> Self {
        Self {
            status: 0,
            code: String::from("engine_unreachable"),
            retry_after: None,
        }
    }

    pub fn message(&self) -> &'static str {
        match self.code.as_str() {
            "invalid_request" => "The enrolment request was not valid.",
            "invalid_token" => "The enrolment token or link is not valid.",
            "insecure_console" => "The admin console address must use HTTPS.",
            "console_mismatch" => "This device is managed by a different admin console.",
            "console_misconfigured" => "The admin console configured on this device is not valid.",
            "user_enrollment_disabled" => {
                "Your organisation does not allow users to enrol this device."
            }
            "unenroll_forbidden" => {
                "Unenrolling this device needs administrator rights. Ask your IT administrator."
            }
            "elevation_required" => {
                "Enrolment changes need administrator rights. Ask your IT administrator."
            }
            "no_pending_enrollment" => "There is no enrolment waiting for confirmation.",
            "fingerprint_mismatch" => {
                "The deployment fingerprint does not match the one you expected."
            }
            "enrollment_refused" => {
                "The admin console refused the enrolment token. Ask IT for a new one."
            }
            "console_unavailable" => {
                "The admin console could not be reached or is busy. Try again later."
            }
            "enrollment_unverified" => "The admin console response could not be verified.",
            "policy_mismatch" => "The admin console does not match this device's enrolment policy.",
            "storage_unavailable" => "Protected local storage is unavailable.",
            "local_transport_required" | "origin_forbidden" => {
                "The local Ellmgate engine refused the request."
            }
            "engine_unreachable" => "The local Ellmgate engine could not be reached.",
            _ => "The enrolment could not be completed.",
        }
    }
}

impl std::fmt::Display for EnrollmentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for EnrollmentError {}

#[derive(Clone, Debug, PartialEq)]
pub struct PreparedEnrollment {
    pub flow_id: String,
    pub status: EnrollmentStatus,
}

#[derive(Clone, Debug, PartialEq)]
pub struct EnrollmentChange {
    pub status: EnrollmentStatus,
    pub restart_required: bool,
    pub console_notified: Option<bool>,
}

impl From<EnrollmentConfirmed> for EnrollmentChange {
    fn from(confirmed: EnrollmentConfirmed) -> Self {
        Self {
            status: confirmed.enrollment,
            restart_required: confirmed.restart_required,
            console_notified: None,
        }
    }
}

impl From<EnrollmentUnenrolled> for EnrollmentChange {
    fn from(unenrolled: EnrollmentUnenrolled) -> Self {
        Self {
            status: unenrolled.enrollment,
            restart_required: false,
            console_notified: Some(unenrolled.console_notified),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NotEnrolledReason {
    LocalTrustSetAside,
    NothingRecorded,
}

pub const ALREADY_NOT_ENROLLED: &str = "This device was already not enrolled for your account; any enrolment data left on this device was cleared.";
pub const TRUST_SET_ASIDE_REASON: &str = "Its enrolment was cleared on this device when the local trust data could not be opened and was set aside. The admin console was not told. Ask your IT administrator to enrol this device again; if the admin console still lists it, they can revoke the old enrolment first.";
pub const NOTHING_RECORDED_REASON: &str =
    "No enrolment is recorded on this device for your account.";

pub fn not_enrolled_report(reason: NotEnrolledReason) -> [&'static str; 2] {
    let why = match reason {
        NotEnrolledReason::LocalTrustSetAside => TRUST_SET_ASIDE_REASON,
        NotEnrolledReason::NothingRecorded => NOTHING_RECORDED_REASON,
    };
    [ALREADY_NOT_ENROLLED, why]
}

pub fn displayable(value: &str) -> Option<&str> {
    let safe = !value.is_empty()
        && value.len() <= MAX_TEXT_LEN
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'.' | b'-' | b':' | b'[' | b']' | b'_' | b'+')
        });
    safe.then_some(value)
}

fn shown(value: Option<&String>) -> Option<&str> {
    value.map(String::as_str).and_then(displayable)
}

pub fn deployment_fingerprint(status: &EnrollmentStatus) -> Option<&str> {
    shown(status.deployment_fingerprint.as_ref())
}

pub fn state_label(state: EnrollmentState) -> &'static str {
    match state {
        EnrollmentState::Unenrolled => "unenrolled",
        EnrollmentState::Enrolled => "enrolled",
        EnrollmentState::Mismatch => "mismatch",
        EnrollmentState::Revoked => "revoked",
        EnrollmentState::Pending => "pending",
    }
}

fn source_label(source: EnrollmentSource) -> &'static str {
    match source {
        EnrollmentSource::Mdm => "mdm",
        EnrollmentSource::User => "user",
    }
}

pub fn group_fingerprint(fingerprint: &str) -> String {
    fingerprint
        .as_bytes()
        .chunks(4)
        .filter_map(|chunk| std::str::from_utf8(chunk).ok())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn console_host_preview(console_or_link: &str) -> Option<(String, bool)> {
    let raw = if console_or_link.starts_with("ellmgate://") {
        reqwest::Url::parse(console_or_link).ok().and_then(|url| {
            url.query_pairs()
                .find(|(name, _)| name == "console")
                .map(|(_, value)| value.into_owned())
        })?
    } else {
        console_or_link.to_string()
    };
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_string();
    let shown = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host,
    };
    displayable(&shown).map(|shown| (shown.to_string(), !raw.is_ascii()))
}

pub fn render_status(status: &EnrollmentStatus) -> String {
    let mut lines = vec![format!("State: {}", state_label(status.state))];
    let fields = [
        (
            "Admin console",
            shown(status.console_host.as_ref()).map(str::to_string),
        ),
        (
            "Deployment fingerprint",
            deployment_fingerprint(status).map(group_fingerprint),
        ),
        (
            "Enrolment ID",
            shown(status.enrollment_id.as_ref()).map(str::to_string),
        ),
        (
            "Enrolled at",
            status
                .enrolled_at
                .map(|enrolled_at| enrolled_at.to_string()),
        ),
        (
            "Source",
            status.source.map(|source| source_label(source).to_string()),
        ),
        (
            "Signing key ID",
            shown(status.kid.as_ref()).map(str::to_string),
        ),
    ];
    for (label, value) in fields {
        if let Some(value) = value {
            lines.push(format!("{label}: {value}"));
        }
    }
    if let Some(device_key) = user_key_summary(status) {
        lines.push(format!("Device key: {device_key}"));
    }
    lines.join("\n")
}

fn attested_age(seconds: u64) -> String {
    match seconds {
        0..60 => String::from("under a minute ago"),
        60..3600 => format!("{} min ago", seconds / 60),
        _ => format!("{} h ago", seconds / 3600),
    }
}

pub fn user_key_summary(status: &EnrollmentStatus) -> Option<String> {
    let user_key = status.user_key.as_ref()?;
    let summary = match (user_key.state, user_key.binding) {
        (UserKeyState::Active, Some(UserKeyBinding::MachineAttested)) => {
            match user_key.attested_age_seconds {
                Some(age) => format!("machine-attested (attested {})", attested_age(age)),
                None => String::from("machine-attested"),
            }
        }
        (UserKeyState::Active, Some(UserKeyBinding::Asserted)) => {
            String::from("asserted (not proof of an enrolled device)")
        }
        (UserKeyState::Active, None) => return None,
        (UserKeyState::None, _) => String::from("none"),
        (UserKeyState::Blocked, _) => String::from("access to this device was removed"),
        (UserKeyState::CapReached, _) => String::from("this device has reached its user limit"),
    };
    Some(summary)
}

async fn bounded_body(response: crate::transport::Resp) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(Ok(chunk)) = stream.next().await {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_RESPONSE_BYTES {
            return None;
        }
    }
    Some(body)
}

pub(crate) fn error_from(status: u16, body: Option<&[u8]>) -> EnrollmentError {
    let error = body
        .and_then(ErrorResponse::decode)
        .map(|response| response.error)
        .filter(|error| error.status == status);
    let code = error
        .as_ref()
        .and_then(|error| displayable(&error.code))
        .unwrap_or("enrollment_failed")
        .to_string();
    EnrollmentError {
        status,
        code,
        retry_after: error.and_then(|error| error.retry_after_seconds),
    }
}

impl crate::Client {
    async fn enrollment_send(
        &self,
        builder: crate::transport::ReqBuilder,
    ) -> Result<(u16, Option<Vec<u8>>), EnrollmentError> {
        let response = builder
            .send()
            .await
            .map_err(|_| EnrollmentError::transport())?;
        let status = response.status().as_u16();
        let body = bounded_body(response).await;
        if !(200..300).contains(&status) {
            return Err(error_from(status, body.as_deref()));
        }
        Ok((status, body))
    }

    async fn enrollment_call<T: DeserializeOwned>(
        &self,
        builder: crate::transport::ReqBuilder,
    ) -> Result<T, EnrollmentError> {
        let (status, body) = self.enrollment_send(builder).await?;
        body.and_then(|body| serde_json::from_slice::<Data<T>>(&body).ok())
            .map(Data::into_inner)
            .ok_or_else(|| error_from(status, None))
    }

    pub async fn enrollment_status(&self) -> Result<EnrollmentStatus, EnrollmentError> {
        self.enrollment_call(self.request(reqwest::Method::GET, ENROLLMENT_PATH))
            .await
    }

    async fn enrollment_prepare(
        &self,
        body: &EnrollmentStartRequest,
    ) -> Result<PreparedEnrollment, EnrollmentError> {
        let prepared: EnrollmentPrepared = self
            .enrollment_call(
                self.request(reqwest::Method::POST, AUTHORIZATIONS_PATH)
                    .json(body),
            )
            .await?;
        let flow_id = displayable(&prepared.flow_id)
            .ok_or_else(|| error_from(201, None))?
            .to_string();
        Ok(PreparedEnrollment {
            flow_id,
            status: prepared.enrollment,
        })
    }

    pub async fn enrollment_prepare_link(
        &self,
        link: &str,
    ) -> Result<PreparedEnrollment, EnrollmentError> {
        self.enrollment_prepare(&EnrollmentStartRequest::Link(EnrollmentLinkStart {
            link: link.to_string(),
        }))
        .await
    }

    pub async fn enrollment_prepare_token(
        &self,
        console_url: &str,
        token: &str,
    ) -> Result<PreparedEnrollment, EnrollmentError> {
        self.enrollment_prepare(&EnrollmentStartRequest::Token(EnrollmentTokenStart {
            console_url: console_url.to_string(),
            token: token.to_string(),
        }))
        .await
    }

    pub async fn enrollment_confirm(
        &self,
        flow_id: &str,
        deployment_fingerprint: &str,
    ) -> Result<EnrollmentChange, EnrollmentError> {
        let body = EnrollmentCompletionRequest {
            deployment_fingerprint: deployment_fingerprint.to_string(),
        };
        let path = format!(
            "{AUTHORIZATIONS_PATH}/{}/completion",
            crate::client::segment(flow_id)
        );
        let confirmed: EnrollmentConfirmed = self
            .enrollment_call(self.request(reqwest::Method::POST, &path).json(&body))
            .await?;
        Ok(confirmed.into())
    }

    pub async fn enrollment_cancel(&self, flow_id: &str) -> Result<(), EnrollmentError> {
        let path = format!("{AUTHORIZATIONS_PATH}/{}", crate::client::segment(flow_id));
        self.enrollment_send(self.request(reqwest::Method::DELETE, &path))
            .await
            .map(|_| ())
    }

    pub async fn enrollment_unenroll(&self) -> Result<EnrollmentChange, EnrollmentError> {
        let unenrolled: EnrollmentUnenrolled = self
            .enrollment_call(
                self.request(reqwest::Method::DELETE, CREDENTIAL_PATH)
                    .query(&[("scope", "user")]),
            )
            .await?;
        Ok(unenrolled.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_engine_api::enrollment::EnrollmentUserKeyStatus;

    fn status_of(state: EnrollmentState) -> EnrollmentStatus {
        EnrollmentStatus {
            state,
            console_host: None,
            console_url: None,
            deployment_fingerprint: None,
            enrollment_id: None,
            enrolled_at: None,
            source: None,
            kid: None,
            recovery_kid: None,
            user_key: None,
        }
    }

    #[test]
    fn engine_errors_map_to_fixed_client_messages() {
        let body = br#"{"error":{"code":"console_unavailable","message":"\u001b[2J injected","status":503,"retryAfterSeconds":30}}"#;
        let error = error_from(503, Some(body));
        assert_eq!(error.code, "console_unavailable");
        assert_eq!(error.retry_after, Some(30));
        assert!(!error.to_string().contains("injected"));
        let hostile = br#"{"error":{"code":"x\u001by","message":"m","status":400}}"#;
        assert_eq!(error_from(400, Some(hostile)).code, "enrollment_failed");
        let mismatched = br#"{"error":{"code":"console_unavailable","message":"m","status":500}}"#;
        assert_eq!(error_from(503, Some(mismatched)).code, "enrollment_failed");
        assert_eq!(
            error_from(500, None).message(),
            "The enrolment could not be completed."
        );
        assert_eq!(
            EnrollmentError::transport().message(),
            "The local Ellmgate engine could not be reached."
        );
    }

    #[test]
    fn the_console_host_is_previewed_in_encoded_form_before_any_network_call() {
        assert_eq!(
            console_host_preview("https://Console.Example.com:8443/"),
            Some((String::from("console.example.com:8443"), false))
        );
        assert_eq!(
            console_host_preview(
                "ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token=egt_x"
            ),
            Some((String::from("console.example.com"), false))
        );
        let (host, non_ascii) =
            console_host_preview("https://\u{0441}onsole.example.com").expect("idn");
        assert!(host.starts_with("xn--"));
        assert!(non_ascii);
        assert_eq!(console_host_preview("ftp://console.example.com"), None);
        assert_eq!(console_host_preview("not a url"), None);
    }

    #[test]
    fn statuses_render_only_safe_text() {
        let status = EnrollmentStatus {
            console_host: Some(String::from("console.example.com:8443")),
            deployment_fingerprint: Some(String::from("56e14d7e3cb7b2c63d511acf38704003")),
            enrollment_id: Some(String::from("id\u{1b}[31m")),
            source: Some(EnrollmentSource::User),
            ..status_of(EnrollmentState::Enrolled)
        };
        let text = render_status(&status);
        assert!(text.contains("State: enrolled"));
        assert!(text.contains("Admin console: console.example.com:8443"));
        assert!(text.contains("Deployment fingerprint: 56e1 4d7e 3cb7 b2c6 3d51 1acf 3870 4003"));
        assert!(text.contains("Source: user"));
        assert!(!text.contains("Enrolment ID"));
        assert_eq!(
            render_status(&status_of(EnrollmentState::Unenrolled)),
            "State: unenrolled"
        );
    }

    #[test]
    fn a_status_outside_the_contract_is_refused() {
        let body = br#"{"data":{"state":"enrolled","source":"user\u001b[31m"}}"#;
        assert!(serde_json::from_slice::<Data<EnrollmentStatus>>(body).is_err());
        let body = br#"{"data":{"state":"sideways"}}"#;
        assert!(serde_json::from_slice::<Data<EnrollmentStatus>>(body).is_err());
    }

    use crate::test_http::within;

    async fn one_shot_engine(
        status: u16,
        body: &'static str,
    ) -> (String, tokio::task::JoinHandle<String>) {
        crate::test_http::one_shot(status, "", body).await
    }

    #[tokio::test]
    async fn a_prepare_posts_the_token_to_the_local_engine_only() {
        let (url, task) = one_shot_engine(
            201,
            r#"{"data":{"flowId":"abcd","expiresInSeconds":600,"enrollment":{"state":"pending","deploymentFingerprint":"56e14d7e3cb7b2c63d511acf38704003"}}}"#,
        )
        .await;
        let client = crate::Client::new(url).with_basic_auth("ellmgate", "secret");
        let prepared =
            within(client.enrollment_prepare_token("https://console.example.com", "egt_x.y"))
                .await
                .expect("prepared");
        assert_eq!(prepared.flow_id, "abcd");
        assert_eq!(prepared.status.state, EnrollmentState::Pending);
        let request = within(task).await.expect("request");
        assert!(request.starts_with("POST /api/v1/device-enrollment/authorizations "));
        assert!(request.contains("x-ellmgate-client: tui/"));
        assert!(
            request
                .to_ascii_lowercase()
                .contains("authorization: basic")
        );
        assert!(!request.contains(r#""action""#));
        assert!(
            request.contains(r#"{"consoleUrl":"https://console.example.com","token":"egt_x.y"}"#)
        );
        assert!(!request.to_ascii_lowercase().contains("origin:"));
    }

    #[tokio::test]
    async fn an_engine_refusal_becomes_a_typed_error() {
        let (url, task) = one_shot_engine(
            422,
            r#"{"error":{"code":"enrollment_refused","message":"x","status":422}}"#,
        )
        .await;
        let client = crate::Client::new(url);
        let error = within(client.enrollment_prepare_link("ellmgate://enroll?console=x#token=y"))
            .await
            .expect_err("refused");
        assert_eq!(error.status, 422);
        assert_eq!(error.code, "enrollment_refused");
        let _ = within(task).await;
        let (url, task) = one_shot_engine(
            200,
            r#"{"data":{"enrollment":{"state":"unenrolled"},"consoleNotified":true}}"#,
        )
        .await;
        let change = within(crate::Client::new(url).enrollment_unenroll())
            .await
            .expect("unenrolled");
        assert_eq!(change.console_notified, Some(true));
        assert!(
            within(task)
                .await
                .expect("request")
                .starts_with("DELETE /api/v1/device-enrollment/credential?scope=user ")
        );
    }

    #[test]
    fn the_device_key_line_describes_the_user_key_without_server_text() {
        let status = |state: UserKeyState, binding: Option<UserKeyBinding>, age: Option<u64>| {
            EnrollmentStatus {
                user_key: Some(EnrollmentUserKeyStatus {
                    state,
                    binding,
                    attested_age_seconds: age,
                }),
                ..status_of(EnrollmentState::Enrolled)
            }
        };
        assert_eq!(
            user_key_summary(&status(
                UserKeyState::Active,
                Some(UserKeyBinding::MachineAttested),
                Some(120)
            )),
            Some(String::from("machine-attested (attested 2 min ago)"))
        );
        assert_eq!(
            user_key_summary(&status(
                UserKeyState::Active,
                Some(UserKeyBinding::MachineAttested),
                None
            )),
            Some(String::from("machine-attested"))
        );
        assert_eq!(
            user_key_summary(&status(
                UserKeyState::Active,
                Some(UserKeyBinding::Asserted),
                None
            )),
            Some(String::from("asserted (not proof of an enrolled device)"))
        );
        assert_eq!(
            user_key_summary(&status(UserKeyState::Blocked, None, None)),
            Some(String::from("access to this device was removed"))
        );
        assert_eq!(
            user_key_summary(&status(UserKeyState::Active, None, None)),
            None
        );
        assert_eq!(
            user_key_summary(&status_of(EnrollmentState::Enrolled)),
            None
        );
        assert!(
            render_status(&status(UserKeyState::CapReached, None, None))
                .ends_with("Device key: this device has reached its user limit")
        );
        assert_eq!(attested_age(7200), "2 h ago");
        assert_eq!(attested_age(5), "under a minute ago");
    }

    #[test]
    fn an_already_unenrolled_device_is_reported_with_its_reason() {
        let cleared = not_enrolled_report(NotEnrolledReason::LocalTrustSetAside);
        assert_eq!(cleared[0], ALREADY_NOT_ENROLLED);
        assert!(cleared[1].contains("could not be opened and was set aside"));
        assert!(cleared[1].contains("IT administrator"));
        assert!(cleared[1].contains("revoke"));
        let never = not_enrolled_report(NotEnrolledReason::NothingRecorded);
        assert_eq!(never, [ALREADY_NOT_ENROLLED, NOTHING_RECORDED_REASON]);
        for line in cleared.iter().chain(never.iter()) {
            assert!(!line.contains("could not be notified"), "{line}");
        }
    }

    #[test]
    fn change_bodies_report_restart_and_console_notification() {
        let unenrolled: EnrollmentChange = EnrollmentUnenrolled {
            enrollment: status_of(EnrollmentState::Unenrolled),
            console_notified: false,
        }
        .into();
        assert_eq!(unenrolled.status.state, EnrollmentState::Unenrolled);
        assert_eq!(unenrolled.console_notified, Some(false));
        assert!(!unenrolled.restart_required);
        let confirmed: EnrollmentChange = EnrollmentConfirmed {
            enrollment: status_of(EnrollmentState::Enrolled),
            restart_required: true,
        }
        .into();
        assert!(confirmed.restart_required);
        assert_eq!(confirmed.console_notified, None);
    }
}
