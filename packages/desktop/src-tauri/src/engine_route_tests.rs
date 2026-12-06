use super::session_password;

const LAUNCH_CONTRACT: &str = include_str!("../../../sdk/contract/engine-launch.contract.json");

#[test]
fn each_launch_password_has_the_published_length_and_is_fresh() {
    let contract: serde_json::Value =
        serde_json::from_str(LAUNCH_CONTRACT).expect("launch contract parses");
    let password = session_password().expect("password");
    assert_eq!(
        Some(password.len() as u64),
        contract["password"]["length"].as_u64()
    );
    assert!(password.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert_ne!(password, session_password().expect("password"));
}
