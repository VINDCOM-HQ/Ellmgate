use serde_json::Value;

const MAX_BODY_LEN: usize = 16 * 1024;
const MAX_DESCRIPTION_LEN: usize = 4 * 1024;
const MAX_REASON_LEN: usize = 64;
const MAX_ERROR_LEN: usize = 64;
const ENTRA_PREFIX: &str = "AADSTS";
const INTERACTION_ERRORS: [&str; 3] =
    ["interaction_required", "consent_required", "login_required"];
const REFUSAL_CODES: [&str; 4] = ["50105", "50057", "50034", "700016"];
pub const CONSOLE_REFUSAL_ERROR: &str = "access_denied";
pub const CONSOLE_REFUSAL_REASON: &str = "account_refused";
const UNKNOWN_ERROR: &str = "unknown_error";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Source {
    Enterprise,
    Community,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Verdict {
    IdpRefused,
    Other,
}

impl Verdict {
    pub fn is_refused(self) -> bool {
        self == Self::IdpRefused
    }
}

struct TokenErrorBody {
    error: String,
    error_description: Option<String>,
    reason: Option<String>,
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn well_formed(error: &str) -> bool {
    (1..=MAX_ERROR_LEN).contains(&error.len())
        && error
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
}

fn optional_text(
    object: &serde_json::Map<String, Value>,
    field: &str,
) -> Result<Option<String>, ()> {
    match object.get(field) {
        None => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(()),
    }
}

fn parse(body: &str) -> Option<TokenErrorBody> {
    if utf16_len(body) > MAX_BODY_LEN {
        return None;
    }
    let value: Value = serde_json::from_str(body).ok()?;
    let object = value.as_object()?;
    let error = TokenErrorBody {
        error: object.get("error")?.as_str()?.to_string(),
        error_description: optional_text(object, "error_description").ok()?,
        reason: optional_text(object, "reason").ok()?,
    };
    let description_fits = error
        .error_description
        .as_deref()
        .is_none_or(|description| utf16_len(description) <= MAX_DESCRIPTION_LEN);
    let reason_fits = error
        .reason
        .as_deref()
        .is_none_or(|reason| utf16_len(reason) <= MAX_REASON_LEN);
    (description_fits && reason_fits && well_formed(&error.error)).then_some(error)
}

fn entra_codes(description: &str) -> Vec<&str> {
    let bytes = description.as_bytes();
    let mut codes = Vec::new();
    let mut from = 0;
    while let Some(offset) = description[from..].find(ENTRA_PREFIX) {
        let start = from + offset;
        let digits_start = start + ENTRA_PREFIX.len();
        let digits_end = bytes[digits_start..]
            .iter()
            .position(|byte| !byte.is_ascii_digit())
            .map_or(bytes.len(), |position| digits_start + position);
        let preceded = start > 0 && bytes[start - 1].is_ascii_alphanumeric();
        if !preceded && digits_end > digits_start {
            codes.push(&description[digits_start..digits_end]);
        }
        from = digits_start;
    }
    codes
}

fn enterprise_refusal(description: &str) -> bool {
    entra_codes(description)
        .iter()
        .any(|code| REFUSAL_CODES.contains(code))
}

fn console_refusal(error: &TokenErrorBody) -> bool {
    error.error == CONSOLE_REFUSAL_ERROR && error.reason.as_deref() == Some(CONSOLE_REFUSAL_REASON)
}

fn refused_by(error: &TokenErrorBody) -> Option<Source> {
    if INTERACTION_ERRORS.contains(&error.error.as_str()) {
        return None;
    }
    if console_refusal(error) {
        return Some(Source::Community);
    }
    let description = error.error_description.as_deref().unwrap_or_default();
    enterprise_refusal(description).then_some(Source::Enterprise)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rejection {
    pub status: u16,
    pub error: String,
    refused_by: Option<Source>,
}

impl Rejection {
    pub fn from_reply(status: u16, body: &str) -> Self {
        let parsed = parse(body);
        Self {
            status,
            error: parsed
                .as_ref()
                .map_or_else(|| String::from(UNKNOWN_ERROR), |error| error.error.clone()),
            refused_by: parsed.as_ref().and_then(refused_by),
        }
    }

    pub fn verdict(&self, source: Source) -> Verdict {
        let definitive =
            (self.status == 400 || self.status == 401) && self.refused_by == Some(source);
        if definitive {
            Verdict::IdpRefused
        } else {
            Verdict::Other
        }
    }

    pub fn is_invalid_grant(&self) -> bool {
        self.error == "invalid_grant"
    }
}

pub fn classify(source: Source, status: Option<u16>, body: Option<&str>) -> Verdict {
    match (status, body) {
        (Some(status), Some(body)) => Rejection::from_reply(status, body).verdict(source),
        _ => Verdict::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CASES: &str =
        include_str!("../../platform-core/test/fixtures/auth/idp-refusal-cases.json");

    fn source(case: &Value) -> Source {
        match case["source"].as_str() {
            Some("enterprise") => Source::Enterprise,
            Some("community") => Source::Community,
            other => panic!("unexpected source {other:?}"),
        }
    }

    fn expected(case: &Value) -> Verdict {
        match case["expected"].as_str() {
            Some("idp_refused") => Verdict::IdpRefused,
            Some("other") => Verdict::Other,
            other => panic!("unexpected verdict {other:?}"),
        }
    }

    #[test]
    fn every_shared_response_case_is_classified_like_platform_core() {
        let fixture: Value = serde_json::from_str(CASES).expect("fixture");
        let responses = fixture["responses"].as_array().expect("responses");
        assert!(responses.len() >= 20);
        for case in responses {
            let status = case["status"]
                .as_u64()
                .map(|status| u16::try_from(status).expect("status"));
            assert_eq!(
                classify(source(case), status, case["body"].as_str()),
                expected(case),
                "{}",
                case["name"]
            );
        }
    }

    #[test]
    fn a_rejection_names_only_a_sanitised_error_code() {
        let rejection = Rejection::from_reply(400, "<html>raw text</html>");
        assert_eq!(rejection.error, "unknown_error");
        assert_eq!(rejection.verdict(Source::Community), Verdict::Other);
        let typed = Rejection::from_reply(
            400,
            r#"{"error":"access_denied","error_description":"text","reason":"account_refused"}"#,
        );
        assert_eq!(typed.error, "access_denied");
        assert_eq!(typed.verdict(Source::Community), Verdict::IdpRefused);
        assert_eq!(typed.verdict(Source::Enterprise), Verdict::Other);
        assert!(!format!("{typed:?}").contains("text"));
    }

    #[test]
    fn both_sources_have_refusals_in_the_shared_cases() {
        let fixture: Value = serde_json::from_str(CASES).expect("fixture");
        let responses = fixture["responses"].as_array().expect("responses");
        for wanted in [Source::Enterprise, Source::Community] {
            assert!(
                responses
                    .iter()
                    .any(|case| source(case) == wanted && expected(case) == Verdict::IdpRefused)
            );
        }
    }

    #[test]
    fn an_oversized_body_is_never_parsed() {
        let padded = format!(
            r#"{{"error":"invalid_grant","error_description":"{}"}}"#,
            "x".repeat(MAX_BODY_LEN)
        );
        assert_eq!(
            classify(Source::Community, Some(400), Some(&padded)),
            Verdict::Other
        );
        assert!(Verdict::IdpRefused.is_refused());
        assert!(!Verdict::Other.is_refused());
    }
}
