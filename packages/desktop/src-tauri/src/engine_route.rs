use tauri::AppHandle;
use tauri_plugin_shell::process::CommandChild;

use crate::engine_endpoint::{self, Readiness};

pub(crate) enum EngineRoute {
    Attached(String),
    Unavailable(String),
    Launched {
        child: CommandChild,
        readiness: Readiness,
        password: String,
    },
}

const PASSWORD_UNAVAILABLE: &str = "The engine password could not be generated";

fn session_password() -> Result<String, String> {
    use ellmgate_engine_api::launch::{SERVER_PASSWORD_BYTES, launch_password};
    let mut random = [0u8; SERVER_PASSWORD_BYTES];
    getrandom::fill(&mut random).map_err(|_| String::from(PASSWORD_UNAVAILABLE))?;
    Ok(launch_password(random))
}

pub(crate) async fn choose_route(app: &AppHandle) -> EngineRoute {
    if let Some(url) = engine_endpoint::saved_server_url(app).await {
        match engine_endpoint::saved_server_confirmed(app, &url).await {
            Ok(true) => return EngineRoute::Attached(url),
            Ok(false) => {}
            Err(refusal) => return EngineRoute::Unavailable(refusal),
        }
    }
    launch_local(app).await
}

fn launched(password: String, outcome: Result<(CommandChild, Readiness), String>) -> EngineRoute {
    match outcome {
        Ok((child, readiness)) => EngineRoute::Launched {
            child,
            readiness,
            password,
        },
        Err(reason) => EngineRoute::Unavailable(reason),
    }
}

#[cfg(unix)]
async fn launch_local(app: &AppHandle) -> EngineRoute {
    let password = match session_password() {
        Ok(password) => password,
        Err(reason) => return EngineRoute::Unavailable(reason),
    };
    let outcome = engine_endpoint::launch_on_socket(app, password.clone()).await;
    launched(password, outcome)
}

#[cfg(not(unix))]
async fn launch_local(app: &AppHandle) -> EngineRoute {
    use crate::engine_launch::{
        engine_port_argument, existing_server_reuse_allowed, release_build,
    };

    let release = release_build();
    let port = engine_port_argument(release, development_port);
    if existing_server_reuse_allowed(release) {
        let local = engine_endpoint::endpoint_for(&crate::engine_process::ListenAddress {
            hostname: None,
            port,
        });
        match engine_endpoint::probe(&local, None).await {
            crate::engine_handshake::Probe::Ready => return EngineRoute::Attached(local),
            crate::engine_handshake::Probe::Refused(refusal) => {
                return EngineRoute::Unavailable(refusal);
            }
            crate::engine_handshake::Probe::NotReady => {}
        }
    }
    let password = match session_password() {
        Ok(password) => password,
        Err(reason) => return EngineRoute::Unavailable(reason),
    };
    let outcome = engine_endpoint::launch_on_port(app, port, password.clone());
    launched(password, outcome)
}

#[cfg(not(unix))]
fn development_port() -> u32 {
    let requested = option_env!("ELLMGATE_PORT")
        .map(str::to_owned)
        .or_else(|| std::env::var("ELLMGATE_PORT").ok())
        .and_then(|value| value.parse::<u16>().ok());
    let chosen = requested.or_else(|| {
        std::net::TcpListener::bind("127.0.0.1:0")
            .and_then(|probe| probe.local_addr())
            .map(|address| address.port())
            .ok()
    });
    u32::from(chosen.unwrap_or(0))
}

#[cfg(test)]
#[path = "engine_route_tests.rs"]
mod tests;
