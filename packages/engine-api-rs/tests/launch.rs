use ellmgate_engine_api::launch::{
    SERVER_PASSWORD_BYTES, SERVER_PASSWORD_ENV, SERVER_USERNAME, SERVER_USERNAME_ENV,
    TCP_SERVE_ARGUMENTS, UNIX_ANNOUNCE_PREFIX, announce_line, launch_password, listening_port,
    loopback_url,
};
use serde_json::Value;

const LAUNCH_CONTRACT: &str = include_str!("../../sdk/contract/engine-launch.contract.json");

fn contract() -> Value {
    serde_json::from_str(LAUNCH_CONTRACT)
        .unwrap_or_else(|error| panic!("the launch contract is not JSON: {error}"))
}

fn strings(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .unwrap_or_else(|| panic!("{value} is not an array"))
        .iter()
        .filter_map(Value::as_str)
        .collect()
}

#[test]
fn the_constants_match_the_published_launch_contract() {
    let contract = contract();
    assert_eq!(contract["username"], SERVER_USERNAME);
    assert_eq!(contract["env"]["username"], SERVER_USERNAME_ENV);
    assert_eq!(contract["env"]["password"], SERVER_PASSWORD_ENV);
    assert_eq!(contract["password"]["randomBytes"], SERVER_PASSWORD_BYTES);
    assert_eq!(strings(&contract["tcpArguments"]), TCP_SERVE_ARGUMENTS);
    assert_eq!(contract["announce"]["unixPrefix"], UNIX_ANNOUNCE_PREFIX);
}

#[test]
fn the_launch_password_has_the_published_encoding_and_length() {
    let password = launch_password([0xab; SERVER_PASSWORD_BYTES]);
    assert_eq!(
        Some(password.len() as u64),
        contract()["password"]["length"].as_u64()
    );
    assert_eq!(password, "ab".repeat(SERVER_PASSWORD_BYTES));
    assert_eq!(
        launch_password([0x0f; SERVER_PASSWORD_BYTES]),
        "0f".repeat(SERVER_PASSWORD_BYTES)
    );
}

#[test]
fn the_announce_line_is_read_exactly_as_published() {
    let contract = contract();
    for entry in contract["announce"]["valid"].as_array().expect("valid") {
        let line = entry["line"].as_str().expect("line");
        let port = entry["port"].as_u64().expect("port");
        assert_eq!(listening_port(line).map(u64::from), Some(port), "{line}");
        assert_eq!(
            listening_port(&format!("{line}\r")).map(u64::from),
            Some(port)
        );
    }
    for line in strings(&contract["announce"]["invalid"]) {
        assert_eq!(listening_port(line), None, "{line}");
    }
}

#[test]
fn only_the_exact_loopback_announcement_yields_a_port() {
    assert_eq!(
        listening_port("ellmgate engine listening on http://127.0.0.1:65535\n"),
        Some(65535)
    );
    assert_eq!(
        listening_port("ellmgate engine listening on http://127.0.0.1:51234\r\n"),
        Some(51234)
    );
    for line in [
        "",
        "ellmgate engine listening on http://127.0.0.1:",
        "ellmgate engine listening on http://127.0.0.1:80a",
        "ellmgate engine listening on http://127.0.0.1:+80",
        "ellmgate engine listening on http://127.0.0.1:080000",
        "ellmgate engine listening on http://localhost:4096",
        " ellmgate engine listening on http://127.0.0.1:4096",
        "note: ellmgate engine listening on http://127.0.0.1:4096",
        "ellmgate engine listening on http://127.0.0.1:4096\n\n",
    ] {
        assert_eq!(listening_port(line), None, "{line:?}");
    }
}

#[test]
fn the_engine_prints_the_line_launchers_read() {
    assert_eq!(
        listening_port(&announce_line(&loopback_url(4096))),
        Some(4096)
    );
    assert!(announce_line("unix:/run/engine.sock").starts_with(UNIX_ANNOUNCE_PREFIX));
    assert_eq!(loopback_url(4096), "http://127.0.0.1:4096");
}
