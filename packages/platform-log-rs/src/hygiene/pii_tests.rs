use super::{contains_personal_data, personal_data_kinds};

fn address(local: &str, domain: &str) -> String {
    [local, "@", domain].concat()
}

#[test]
fn an_email_address_is_personal_data() {
    let text = format!(
        "ask {} about the release",
        address("jane.doe", "example.org")
    );
    assert_eq!(personal_data_kinds(&text), vec!["email_address"]);
    assert!(contains_personal_data(&text));
}

#[test]
fn phone_numbers_in_common_shapes_are_personal_data() {
    for number in [
        ["+61 412", " 345 678"].concat(),
        ["+1 (415)", " 555-0100"].concat(),
        ["0412 345", " 678"].concat(),
        ["(02) 9876", " 5432"].concat(),
        ["415-555", "-0100"].concat(),
        ["04123", "45678"].concat(),
    ] {
        let text = format!("call {number} when the build breaks");
        assert_eq!(personal_data_kinds(&text), vec!["phone_number"], "{number}");
    }
}

#[test]
fn ordinary_engineering_text_is_not_personal_data() {
    for text in [
        "Run the payment tests one file at a time",
        "Version 1.2.3 fixed the flaky retry",
        "The build on 2026-12-18 10:30 took 12 minutes",
        "Keep batches under 200,000 rows",
        "Port 8080 conflicts with the proxy",
        "Use the @types/node package for typings",
        "Line 1234567 of the log is noise",
    ] {
        assert!(personal_data_kinds(text).is_empty(), "{text}");
    }
}

#[test]
fn the_credential_floor_is_unchanged_by_the_personal_data_kinds() {
    let text = format!("mail {}", address("ops", "example.com"));
    assert!(!crate::hygiene::contains_credential(&text));
    assert_eq!(crate::hygiene::redact(&text), text);
}
