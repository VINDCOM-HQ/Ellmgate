use serde_json::json;

use super::*;

const THUMBPRINT: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

fn grant(mode: &str) -> serde_json::Value {
    json!({
        "mode": mode,
        "privilegeEscalation": "controls",
        "boundTo": { "subject": "user-1", "deviceKeyThumbprint": THUMBPRINT },
    })
}

#[test]
fn every_mode_reads_and_writes_in_snake_case() {
    for mode in ElevatedMode::ALL {
        let parsed: ElevatedExecution =
            serde_json::from_value(grant(mode)).expect("a valid grant reads");
        assert_eq!(parsed.mode.as_str(), mode);
        assert_eq!(serde_json::to_value(&parsed).expect("writes"), grant(mode));
    }
}

#[test]
fn an_unknown_field_or_mode_is_refused() {
    let mut extra = grant("allow");
    extra["note"] = json!("x");
    assert!(serde_json::from_value::<ElevatedExecution>(extra).is_err());
    assert!(serde_json::from_value::<ElevatedExecution>(grant("sometimes")).is_err());
    let mut unbound = grant("allow");
    unbound.as_object_mut().expect("object").remove("boundTo");
    assert!(serde_json::from_value::<ElevatedExecution>(unbound).is_err());
}

#[test]
fn refuse_is_the_strictest_and_allow_the_loosest() {
    use ElevatedMode::{Allow, Approve, Refuse};
    assert_eq!(Allow.stricter(Approve), Approve);
    assert_eq!(Approve.stricter(Allow), Approve);
    assert_eq!(Approve.stricter(Refuse), Refuse);
    assert_eq!(Refuse.stricter(Allow), Refuse);
}

#[test]
fn a_grant_is_bound_to_one_subject_and_one_device_key() {
    let parsed: ElevatedExecution =
        serde_json::from_value(grant("allow")).expect("a valid grant reads");
    assert!(parsed.grants());
    assert!(parsed.bound_to("user-1", THUMBPRINT));
    assert!(!parsed.bound_to("user-2", THUMBPRINT));
    assert!(!parsed.bound_to("user-1", &"B".repeat(43)));
    let unbound = ElevatedExecution {
        bound_to: ElevatedBinding {
            subject: String::from("user-1"),
            device_key_thumbprint: None,
        },
        ..parsed
    };
    assert!(!unbound.bound_to("user-1", THUMBPRINT));
}

#[test]
fn a_thumbprint_is_43_base64url_characters() {
    assert!(is_device_key_thumbprint(THUMBPRINT));
    assert!(is_device_key_thumbprint(
        &"a-_9"
            .repeat(10)
            .chars()
            .chain("abc".chars())
            .collect::<String>()
    ));
    assert!(!is_device_key_thumbprint(&"A".repeat(42)));
    assert!(!is_device_key_thumbprint(&"A".repeat(44)));
    assert!(!is_device_key_thumbprint(&format!("{}+", "A".repeat(42))));
}

#[test]
fn a_subject_is_present_and_bounded() {
    assert!(is_bound_subject("user-1"));
    assert!(!is_bound_subject(""));
    assert!(is_bound_subject(&"u".repeat(BOUND_SUBJECT_MAX_LEN)));
    assert!(!is_bound_subject(&"u".repeat(BOUND_SUBJECT_MAX_LEN + 1)));
}
