use std::io::{IsTerminal, Read};
use std::path::Path;

use anyhow::{Context, Result};

use crate::cli::Options;
use crate::state::StartupOptions;

pub(crate) struct Connection {
    pub url: Option<String>,
    pub directory: Option<String>,
    pub password: Option<String>,
}

pub(crate) const PASSWORD_ENV: [&str; 1] = [ellmgate_engine_api::launch::SERVER_PASSWORD_ENV];

pub(crate) enum Endpoint {
    Http(String),
    #[cfg(unix)]
    Unix(std::path::PathBuf),
}

pub(crate) fn endpoint(url: &str) -> Result<Endpoint> {
    match url.strip_prefix(crate::cli::UNIX_SCHEME) {
        Some(path) => unix_endpoint(path),
        None => Ok(Endpoint::Http(url.to_string())),
    }
}

#[cfg(unix)]
fn unix_endpoint(path: &str) -> Result<Endpoint> {
    let socket = std::path::PathBuf::from(path);
    if !socket.is_absolute() {
        anyhow::bail!("attach socket path must be absolute");
    }
    verify_private_socket(&socket)?;
    Ok(Endpoint::Unix(socket))
}

#[cfg(not(unix))]
fn unix_endpoint(_path: &str) -> Result<Endpoint> {
    anyhow::bail!("unix socket attach is only supported on Unix")
}

#[cfg(unix)]
fn verify_private_socket(socket: &Path) -> Result<()> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};

    let directory = socket
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .context("attach socket path has no directory")?;
    let metadata = std::fs::symlink_metadata(directory).with_context(|| {
        format!(
            "could not inspect the attach socket directory {}",
            directory.display()
        )
    })?;
    if !metadata.file_type().is_dir() {
        anyhow::bail!("attach socket directory must be a real directory, not a link");
    }
    if metadata.uid() != unsafe { libc::geteuid() } {
        anyhow::bail!("attach socket directory is not owned by the current user");
    }
    if metadata.mode() & 0o777 != 0o700 {
        anyhow::bail!("attach socket directory must be private to the current user (mode 0700)");
    }
    let socket_metadata = std::fs::symlink_metadata(socket)
        .with_context(|| format!("could not inspect the attach socket {}", socket.display()))?;
    if !socket_metadata.file_type().is_socket() {
        anyhow::bail!("attach socket path is not a unix socket");
    }
    Ok(())
}

fn first_present(keys: &[&str], env: impl Fn(&str) -> Option<String>) -> Option<String> {
    keys.iter().find_map(|key| env(key))
}

pub(crate) fn take_password_env() -> Option<String> {
    development_password(cfg!(debug_assertions), take_env(&PASSWORD_ENV))
}

fn development_password(development: bool, taken: Option<String>) -> Option<String> {
    taken.filter(|_| development)
}

fn take_env(keys: &[&str]) -> Option<String> {
    let value = first_present(keys, |key| std::env::var(key).ok());
    for key in keys {
        unsafe { std::env::remove_var(key) };
    }
    value
}

impl Connection {
    pub fn resolve(options: &Options, env_password: Option<String>) -> Result<Self> {
        let file_password = options
            .password_file
            .as_deref()
            .map(read_password_file)
            .transpose()?;
        let connection = Self::from_env(options, env_password, |key| std::env::var(key).ok());
        let connection = Self {
            password: file_password.or(connection.password),
            ..connection
        };
        let directory = match &options.directory {
            Some(directory) => {
                let resolved = resolve_directory(directory, connection.url.is_some())?;
                if Path::new(&resolved).is_dir() {
                    std::env::set_current_dir(&resolved)
                        .context("could not enter the project directory")?;
                }
                Some(resolved)
            }
            None => connection.directory,
        };
        Ok(Self {
            directory,
            ..connection
        })
    }

    fn from_env(
        options: &Options,
        env_password: Option<String>,
        env: impl Fn(&str) -> Option<String>,
    ) -> Self {
        Self {
            url: options.attach_url.clone().or_else(|| {
                cfg!(debug_assertions)
                    .then(|| env("ELLMGATE_URL"))
                    .flatten()
                    .filter(|url| !url.is_empty())
            }),
            directory: options.directory.clone().or_else(|| {
                cfg!(debug_assertions)
                    .then(|| env("ELLMGATE_DIRECTORY"))
                    .flatten()
                    .filter(|dir| !dir.is_empty())
            }),
            password: options.password.clone().or(env_password),
        }
    }
}

const DEFAULT_API_USER: &str = "ellmgate";

pub(crate) fn api_user(env: impl Fn(&str) -> Option<String>) -> String {
    cfg!(debug_assertions)
        .then(|| env("ELLMGATE_API_USER"))
        .flatten()
        .filter(|user| !user.is_empty())
        .unwrap_or_else(|| DEFAULT_API_USER.to_string())
}

const MAX_PASSWORD_FILE_BYTES: u64 = 1024;

pub(crate) fn read_password_file(path: &str) -> Result<String> {
    let bytes = ellmgate_local_storage::machine_trust::take_private_user_file(
        Path::new(path),
        MAX_PASSWORD_FILE_BYTES,
    )
    .context("the --password-file was refused")?;
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| anyhow::anyhow!("the --password-file does not hold text"))?;
    let password = text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text);
    if password.is_empty() || password.chars().any(char::is_control) {
        anyhow::bail!("the --password-file must hold a single line password");
    }
    Ok(password.to_string())
}

fn resolve_directory(directory: &str, attach: bool) -> Result<String> {
    let path = Path::new(directory);
    if attach && path.is_absolute() {
        return Ok(directory.to_string());
    }
    match path.canonicalize() {
        Ok(path) if path.is_dir() => Ok(path.to_string_lossy().into_owned()),
        Ok(_) => anyhow::bail!("project path is not a directory"),
        Err(_) if attach => Ok(directory.to_string()),
        Err(error) => Err(error).context("could not resolve the project directory"),
    }
}

pub(crate) fn state_options(options: &Options) -> Result<StartupOptions> {
    let mut piped = String::new();
    if !std::io::stdin().is_terminal() {
        std::io::stdin()
            .read_to_string(&mut piped)
            .context("could not read the prompt from stdin")?;
    }
    Ok(StartupOptions {
        session: options.session.clone(),
        continue_last: options.continue_last,
        fork: options.fork,
        model: options
            .model
            .as_ref()
            .and_then(|model| model.split_once('/'))
            .map(|(provider, model)| (provider.to_string(), model.to_string())),
        agent: options.agent.clone(),
        prompt: merge_prompt(&piped, options.prompt.as_deref()),
    })
}

fn merge_prompt(piped: &str, prompt: Option<&str>) -> Option<String> {
    match (piped.is_empty(), prompt.filter(|prompt| !prompt.is_empty())) {
        (true, None) => None,
        (true, Some(prompt)) => Some(prompt.to_string()),
        (false, None) => Some(piped.to_string()),
        (false, Some(prompt)) => Some(format!("{piped}\n{prompt}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_attach_options_override_environment_defaults() {
        let options = Options {
            attach_url: Some("http://localhost:5000".into()),
            directory: Some("project".into()),
            password: Some("explicit-password".into()),
            ..Options::default()
        };
        let connection = Connection::from_env(&options, Some("environment".into()), |_| {
            Some("environment".into())
        });
        assert_eq!(connection.url, options.attach_url);
        assert_eq!(connection.directory, options.directory);
        assert_eq!(connection.password, options.password);
    }

    #[test]
    fn environment_password_is_used_when_no_option_is_given() {
        let connection =
            Connection::from_env(&Options::default(), Some("env-password".into()), |_| None);
        assert_eq!(connection.password.as_deref(), Some("env-password"));
        assert!(connection.url.is_none());
    }

    #[test]
    fn the_server_password_is_the_only_password_variable() {
        let password = first_present(&PASSWORD_ENV, |key| {
            (key == "ELLMGATE_SERVER_PASSWORD").then(|| "server-password".into())
        });
        assert_eq!(password.as_deref(), Some("server-password"));
        assert_eq!(PASSWORD_ENV, ["ELLMGATE_SERVER_PASSWORD"]);
    }

    #[test]
    fn a_release_build_takes_no_attach_password_from_the_environment() {
        assert_eq!(
            development_password(false, Some(String::from("env-password"))),
            None
        );
        assert_eq!(
            development_password(true, Some(String::from("env-password"))).as_deref(),
            Some("env-password")
        );
        let name = format!("ELLMGATE_TUI_TEST_RELEASE_PASSWORD_{}", std::process::id());
        unsafe { std::env::set_var(&name, "secret") };
        let taken = development_password(false, take_env(&[name.as_str()]));
        assert_eq!(taken, None);
        assert!(std::env::var_os(&name).is_none());
    }

    #[test]
    fn taking_secret_environment_removes_every_variable_from_the_process() {
        let first = format!("ELLMGATE_TUI_TEST_SECRET_A_{}", std::process::id());
        let second = format!("ELLMGATE_TUI_TEST_SECRET_B_{}", std::process::id());
        unsafe {
            std::env::set_var(&first, "first-secret");
            std::env::set_var(&second, "second-secret");
        }
        let taken = take_env(&[first.as_str(), second.as_str()]);
        assert_eq!(taken.as_deref(), Some("first-secret"));
        assert!(std::env::var_os(&first).is_none());
        assert!(std::env::var_os(&second).is_none());
    }

    #[test]
    fn taking_absent_secret_environment_yields_nothing() {
        let name = format!("ELLMGATE_TUI_TEST_ABSENT_{}", std::process::id());
        assert_eq!(take_env(&[name.as_str()]), None);
    }

    #[test]
    fn http_attach_urls_resolve_to_an_http_endpoint() {
        match endpoint("http://127.0.0.1:4096") {
            Ok(Endpoint::Http(url)) => assert_eq!(url, "http://127.0.0.1:4096"),
            _ => panic!("expected an HTTP endpoint"),
        }
    }

    #[test]
    fn relative_unix_socket_endpoints_are_rejected() {
        assert!(endpoint("unix:engine.sock").is_err());
        assert!(endpoint("unix:").is_err());
    }

    #[cfg(not(unix))]
    #[test]
    fn unix_socket_endpoints_are_rejected_off_unix() {
        assert!(endpoint("unix:/run/user/1000/ellmgate-x/engine.sock").is_err());
    }

    #[cfg(unix)]
    mod unix_socket {
        use super::super::*;
        use std::os::unix::fs::PermissionsExt;

        fn private_dir(label: &str) -> std::path::PathBuf {
            let dir = std::env::temp_dir().join(format!(
                "ellmgate-tui-attach-{label}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir(&dir).unwrap();
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
            dir
        }

        fn url(socket: &Path) -> String {
            format!("unix:{}", socket.display())
        }

        #[test]
        fn a_socket_in_a_private_user_directory_is_accepted() {
            let dir = private_dir("ok");
            let socket = dir.join("engine.sock");
            let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let resolved = endpoint(&url(&socket));
            std::fs::remove_dir_all(&dir).unwrap();
            match resolved {
                Ok(Endpoint::Unix(path)) => assert_eq!(path, socket),
                _ => panic!("expected a unix socket endpoint"),
            }
        }

        #[test]
        fn a_socket_in_a_group_or_world_accessible_directory_is_rejected() {
            let dir = private_dir("open");
            let socket = dir.join("engine.sock");
            let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
            let resolved = endpoint(&url(&socket));
            std::fs::remove_dir_all(&dir).unwrap();
            assert!(resolved.is_err());
        }

        #[test]
        fn a_regular_file_is_not_accepted_as_the_socket() {
            let dir = private_dir("file");
            let socket = dir.join("engine.sock");
            std::fs::write(&socket, b"").unwrap();
            let resolved = endpoint(&url(&socket));
            std::fs::remove_dir_all(&dir).unwrap();
            assert!(resolved.is_err());
        }

        #[test]
        fn a_missing_socket_is_rejected() {
            let dir = private_dir("missing");
            let resolved = endpoint(&url(&dir.join("engine.sock")));
            std::fs::remove_dir_all(&dir).unwrap();
            assert!(resolved.is_err());
        }

        #[test]
        fn a_symlinked_socket_directory_is_rejected() {
            let dir = private_dir("target");
            let socket = dir.join("engine.sock");
            let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
            let link = std::env::temp_dir()
                .join(format!("ellmgate-tui-attach-link-{}", std::process::id()));
            let _ = std::fs::remove_file(&link);
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            let resolved = endpoint(&url(&link.join("engine.sock")));
            std::fs::remove_file(&link).unwrap();
            std::fs::remove_dir_all(&dir).unwrap();
            assert!(resolved.is_err());
        }
    }

    #[test]
    fn absolute_attach_directories_are_passed_through_verbatim() {
        let existing = std::env::temp_dir();
        let raw = existing.to_string_lossy().into_owned();
        assert_eq!(resolve_directory(&raw, true).unwrap(), raw);
    }

    #[test]
    fn the_attach_url_environment_variable_only_works_in_a_debug_build() {
        let connection = Connection::from_env(&Options::default(), None, |key| {
            (key == "ELLMGATE_URL").then(|| String::from("http://127.0.0.1:4096"))
        });
        assert_eq!(
            connection.url.is_some(),
            cfg!(debug_assertions),
            "ELLMGATE_URL is a development switch"
        );
    }

    #[test]
    fn the_start_folder_environment_variable_only_works_in_a_debug_build() {
        let connection = Connection::from_env(&Options::default(), None, |key| {
            (key == "ELLMGATE_DIRECTORY").then(|| String::from("/tmp/elsewhere"))
        });
        assert_eq!(connection.directory.is_some(), cfg!(debug_assertions));
        let explicit = Options {
            directory: Some(String::from("project")),
            ..Options::default()
        };
        let connection = Connection::from_env(&explicit, None, |_| Some(String::from("/tmp/x")));
        assert_eq!(connection.directory.as_deref(), Some("project"));
    }

    #[test]
    fn the_api_user_variable_only_works_in_a_debug_build() {
        let user = api_user(|key| (key == "ELLMGATE_API_USER").then(|| String::from("other")));
        let expected = if cfg!(debug_assertions) {
            "other"
        } else {
            "ellmgate"
        };
        assert_eq!(user, expected);
        assert_eq!(api_user(|_| Some(String::new())), "ellmgate");
        assert_eq!(api_user(|_| None), "ellmgate");
    }

    #[test]
    fn empty_connection_defaults_do_not_enable_attach() {
        let connection = Connection::from_env(&Options::default(), None, |_| Some(String::new()));
        assert!(connection.url.is_none());
        assert!(connection.directory.is_none());
    }

    #[test]
    fn remote_attach_can_keep_a_directory_absent_from_the_local_machine() {
        let missing =
            std::env::temp_dir().join(format!("ellmgate-absent-project-{}", std::process::id()));
        let missing = missing.to_string_lossy();
        assert_eq!(resolve_directory(&missing, true).unwrap(), missing);
        assert!(resolve_directory(&missing, false).is_err());
    }

    #[test]
    fn local_directory_is_resolved_to_an_absolute_path() {
        let directory = resolve_directory(".", false).unwrap();
        assert!(Path::new(&directory).is_absolute());
        assert!(Path::new(&directory).is_dir());
    }

    #[test]
    fn piped_context_precedes_explicit_prompt_without_discarding_either() {
        assert_eq!(
            merge_prompt("diff\n", Some("review this")),
            Some("diff\n\nreview this".into())
        );
        assert_eq!(merge_prompt("diff", None), Some("diff".into()));
        assert_eq!(merge_prompt("", Some("review")), Some("review".into()));
        assert_eq!(merge_prompt("", None), None);
    }
}

#[cfg(test)]
#[path = "password_file_tests.rs"]
mod password_file_tests;
