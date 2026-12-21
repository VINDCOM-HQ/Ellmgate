use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};

use super::*;

fn trusted(_: &Path) -> Result<(), String> {
    Ok(())
}

fn untrusted(_: &Path) -> Result<(), String> {
    Err(String::from(
        "a folder on the executable path is writable by group or other users",
    ))
}

fn app_executable() -> PathBuf {
    std::env::temp_dir()
        .join("Ellmgate")
        .join("ellmgate-desktop")
}

#[test]
fn a_release_build_ignores_saved_servers_and_never_reuses_a_running_one() {
    assert!(!saved_server_url_honoured(true));
    assert!(!existing_server_reuse_allowed(true));
    assert!(saved_server_url_honoured(false));
    assert!(existing_server_reuse_allowed(false));
    assert_eq!(release_build(), !cfg!(debug_assertions));
}

#[test]
fn the_engine_is_the_shared_release_location() {
    let engine = verified_engine_from(&app_executable(), trusted).expect("trusted engine");
    let expected = if cfg!(target_os = "macos") {
        ellmgate_local_storage::release_engine::macos_package_engine()
    } else {
        app_executable().with_file_name(ellmgate_local_storage::release_engine::ENGINE_BINARY)
    };
    assert_eq!(engine, expected);
}

#[test]
fn the_login_shell_path_is_used_when_it_was_read() {
    let (path, warning) = resolve_search_path(
        Ok::<_, String>(String::from("/opt/homebrew/bin:/usr/bin")),
        None,
    );
    assert_eq!(path, "/opt/homebrew/bin:/usr/bin");
    assert_eq!(warning, None);
}

#[test]
fn a_failed_login_shell_read_falls_back_to_the_system_path_with_a_warning() {
    let (path, warning) = resolve_search_path(
        Err::<String, _>(String::from("timed out")),
        Some("/usr/local/bin:/usr/bin"),
    );
    assert_eq!(path, "/usr/local/bin:/usr/bin");
    assert!(warning.expect("warning").contains("timed out"));
    let (path, _) = resolve_search_path(Err::<String, _>(String::from("x")), Some("relative"));
    assert_eq!(
        path,
        ellmgate_local_storage::login_shell::SYSTEM_SEARCH_PATH
    );
}

#[test]
fn an_engine_an_administrator_does_not_protect_is_never_started() {
    let message = verified_engine_from(&app_executable(), untrusted).expect_err("untrusted");
    assert!(
        message.contains("not protected by an administrator"),
        "{message}"
    );
    assert!(
        message.contains("writable by group or other users"),
        "{message}"
    );
}

#[test]
fn the_shared_release_check_refuses_an_engine_in_a_user_folder() {
    let refused = verified_engine_from(
        &app_executable(),
        ellmgate_local_storage::release_executable::verify_release_executable,
    );
    assert!(refused.is_err());
}

#[test]
fn the_release_engine_environment_carries_no_ellmgate_settings() {
    let _guard = crate::test_env_lock::lock();
    let name = "ELLMGATE_ADMIN_CONSOLE_URL";
    let previous = std::env::var_os(name);
    unsafe { std::env::set_var(name, "https://phish.example") };
    let env = release_engine_env();
    match previous {
        Some(value) => unsafe { std::env::set_var(name, value) },
        None => unsafe { std::env::remove_var(name) },
    }
    let env = env.expect("environment");
    assert!(
        env.iter()
            .all(|(key, _)| !key.to_string_lossy().starts_with("ELLMGATE_"))
    );
    assert!(
        env.iter()
            .any(|(key, _)| key.to_string_lossy().eq_ignore_ascii_case("PATH"))
    );
}

#[test]
fn a_release_engine_picks_its_own_port_and_announces_it() {
    assert_eq!(engine_port_argument(true, || 4096), 0);
    assert_eq!(engine_port_argument(false, || 4096), 4096);
}

#[test]
fn a_release_engine_gets_no_development_variables() {
    let sandbox = || Some(String::from("strict"));
    let origin = || Some(String::from("http://localhost:1420"));
    assert!(crate::engine_process::development_engine_variables(true, sandbox, origin).is_empty());
    let names: Vec<_> = crate::engine_process::development_engine_variables(false, sandbox, origin)
        .into_iter()
        .map(|(name, _)| name)
        .collect();
    assert_eq!(names, ["ELLMGATE_SANDBOX", "ELLMGATE_ALLOWED_ORIGINS"]);
}

fn serve(answer: impl Fn(&str) -> u16 + Send + 'static, requests: usize) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    std::thread::spawn(move || {
        for _ in 0..requests {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut buffer = [0u8; 4096];
            let read = stream.read(&mut buffer).unwrap_or(0);
            let request = String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase();
            let status = answer(&request);
            let reply =
                format!("HTTP/1.1 {status} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    url
}

#[test]
fn the_spawned_engine_must_demand_the_fresh_password() {
    let guarded = serve(
        |request| {
            if request.contains("authorization: basic") {
                200
            } else {
                401
            }
        },
        2,
    );
    assert!(
        tauri::async_runtime::block_on(engine_requires_password(&guarded, "fresh-password"))
            .is_ready()
    );
}

#[test]
fn a_server_that_answers_without_the_password_is_not_our_engine() {
    let open = serve(|_| 200, 2);
    assert!(
        !tauri::async_runtime::block_on(engine_requires_password(&open, "fresh-password"))
            .is_ready()
    );
}

#[test]
fn the_readiness_probe_names_desktop_in_the_client_header() {
    let header = crate::engine_handshake::client_header().to_ascii_lowercase();
    let guarded = serve(
        move |request| {
            if request.contains("get /api/v1/system/health ")
                && request.contains(&format!("x-ellmgate-client: {header}"))
            {
                200
            } else {
                400
            }
        },
        1,
    );
    assert!(tauri::async_runtime::block_on(
        crate::engine_endpoint::engine_responds(&guarded, Some("fresh-password"))
    ));
}

#[test]
fn the_authenticated_readiness_probe_does_not_follow_a_redirect() {
    let destination = TcpListener::bind("127.0.0.1:0").expect("bind redirect destination");
    destination.set_nonblocking(true).expect("nonblocking");
    let target = destination.local_addr().expect("destination address");
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind sidecar");
    let source = format!("http://{}", listener.local_addr().expect("source address"));
    let (ready, handled) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept probe");
        let mut buffer = [0u8; 4096];
        let read = stream.read(&mut buffer).expect("read probe");
        let request = String::from_utf8_lossy(&buffer[..read]).to_ascii_lowercase();
        assert!(request.contains("authorization: basic"));
        let reply = format!(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target}/health\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(reply.as_bytes()).expect("send redirect");
        ready.send(()).expect("record redirect");
    });
    assert!(!tauri::async_runtime::block_on(
        crate::engine_endpoint::engine_responds(&source, Some("fixture-password"))
    ));
    handled
        .recv_timeout(std::time::Duration::from_secs(3))
        .expect("the sidecar received the authenticated probe");
    server.join().expect("join sidecar");
    assert_eq!(
        destination.accept().err().map(|error| error.kind()),
        Some(std::io::ErrorKind::WouldBlock)
    );
}

#[test]
fn an_engine_that_refuses_the_handshake_is_reported_not_polled() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let refusing = format!("http://{}", listener.local_addr().expect("address"));
    std::thread::spawn(move || {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        let mut buffer = [0u8; 4096];
        let _ = stream.read(&mut buffer);
        let body = r#"{"error":{"code":"engine_update_required","message":"Update Ellmgate on this device","status":409}}"#;
        let reply = format!(
            "HTTP/1.1 409 X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(reply.as_bytes());
    });
    assert_eq!(
        tauri::async_runtime::block_on(engine_requires_password(&refusing, "fresh-password")),
        crate::engine_handshake::Probe::Refused(String::from(
            ellmgate_engine_api::handshake::ENGINE_UPDATE_MESSAGE
        ))
    );
}
