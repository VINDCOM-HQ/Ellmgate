use super::*;

#[test]
fn a_configured_port_yields_a_listen_address() {
    let address = listen_address_from(r#"{"server":{"hostname":"0.0.0.0","port":4100},"other":1}"#)
        .expect("address");
    assert_eq!(address.hostname.as_deref(), Some("0.0.0.0"));
    assert_eq!(address.port, 4100);
}

#[test]
fn settings_without_a_port_or_server_section_yield_nothing() {
    assert!(listen_address_from(r#"{"server":{"hostname":"127.0.0.1"}}"#).is_none());
    assert!(listen_address_from(r#"{"model":"x"}"#).is_none());
    assert!(listen_address_from("not json").is_none());
}

#[test]
fn the_login_shell_script_quotes_the_engine_path() {
    let engine = std::path::Path::new("/opt/ellmgate dev/ellmgate-engine");
    assert_eq!(
        login_shell_script("/bin/zsh", engine, &["serve", "--socket", "/tmp/e.sock"]),
        "\"/opt/ellmgate dev/ellmgate-engine\" serve --socket /tmp/e.sock"
    );
}

#[test]
fn nushell_gets_the_external_call_operator() {
    let engine = std::path::Path::new("/opt/ellmgate-engine");
    assert_eq!(
        login_shell_script("/usr/bin/nu", engine, &["debug", "config"]),
        "^\"/opt/ellmgate-engine\" debug config"
    );
}
