use axum::http::StatusCode;

use super::*;

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_string()).collect()
}

#[test]
fn a_title_is_trimmed_and_must_be_present_and_short() {
    assert_eq!(checked_title("  Plan  ").ok().as_deref(), Some("Plan"));
    for bad in ["   ", &"x".repeat(201)] {
        let error = checked_title(bad)
            .err()
            .unwrap_or_else(|| panic!("accepted"));
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(error.openai_error_param(), Some("title"));
    }
}

#[test]
fn tags_are_trimmed_deduplicated_case_insensitively_and_bounded() {
    assert_eq!(
        checked_tags(&strings(&[" Ops ", "ops", "", "Billing"])).ok(),
        Some(strings(&["Ops", "Billing"]))
    );
    let many: Vec<String> = (0..21).map(|n| format!("t{n}")).collect();
    assert!(checked_tags(&many).is_err());
    assert!(checked_tags(&strings(&[&"x".repeat(65)])).is_err());
    let repeated: Vec<String> = (0..30).map(|_| String::from("same")).collect();
    assert_eq!(checked_tags(&repeated).ok(), Some(strings(&["same"])));
}

#[test]
fn a_bot_may_not_move_a_session_between_folders() {
    let bot = crate::test_support::delegation::delegated_user(
        crate::ids::TenantId::new(Uuid::now_v7()),
        crate::ids::UserId::new(Uuid::now_v7()),
        crate::test_support::delegation::delegation(&["recall"], &[]),
    )
    .unwrap_or_else(|| panic!("delegated user fixture"));
    let person = AuthedUser::for_test(
        crate::ids::TenantId::new(Uuid::now_v7()),
        crate::ids::UserId::new(Uuid::now_v7()),
    );
    let move_folder = UpdateSessionRequest {
        folder_id: Some(None),
        ..UpdateSessionRequest::default()
    };
    let archive = UpdateSessionRequest {
        archived: Some(true),
        ..UpdateSessionRequest::default()
    };
    let refused = refuse_bot_folder_move(&bot, &move_folder).err();
    assert_eq!(refused.map(|e| e.status()), Some(StatusCode::FORBIDDEN));
    assert!(refuse_bot_folder_move(&bot, &archive).is_ok());
    assert!(refuse_bot_folder_move(&person, &move_folder).is_ok());
}
