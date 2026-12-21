#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Options {
    pub directory: Option<String>,
    pub model: Option<String>,
    pub continue_last: bool,
    pub session: Option<String>,
    pub fork: bool,
    pub prompt: Option<String>,
    pub agent: Option<String>,
    pub attach_url: Option<String>,
    pub password: Option<String>,
    pub password_file: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Action {
    Run(Options),
    Help,
    Version,
    Keychain(KeychainCommand),
    Enrollment(crate::enrollment_cli::Command),
    SignIn,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum KeychainCommand {
    List,
    Forget { account: String, confirmed: bool },
}

pub(crate) const HELP: &str = "\
Usage: ellmgate-tui [project] [options]
       ellmgate-tui attach <url | unix:/absolute/socket/path> [options]
       ellmgate-tui keychain [list]
       ellmgate-tui keychain forget <account> [--yes]
       ellmgate-tui enroll <console-url> --token-file <path> [--fingerprint <hex>] [--json]
       ellmgate-tui enroll <console-url> --token-stdin [--fingerprint <hex>] [--json]
       ellmgate-tui enroll --link-file <path> [--fingerprint <hex>] [--json]
       ellmgate-tui enroll --link-stdin [--fingerprint <hex>] [--json]
       ellmgate-tui enroll --machine --token-file <path> [--json]
       ellmgate-tui unenroll [--machine] [--yes]
       ellmgate-tui enrollment status [--machine] [--json]
       ellmgate-tui sign-in

Options:
  -m, --model <provider/model>  Model to use
  -c, --continue                Continue the last session
  -s, --session <id>            Continue a specific session
      --fork                    Fork the continued session
      --prompt <text>           Initial prompt
      --agent <name>            Agent to use
      --directory, --dir <path> Working directory
  -p, --password <password>     Server password for attach
      --password-file <path>    Read the attach password from a private file, then delete it
      --yes                     Confirm a keychain removal or an unenrolment
  -h, --help                    Show help
  -v, -V, --version             Show version

Enrolment options:
      --token-file <path>       Read the enrolment token from a file only you can read
      --token-stdin             Read the enrolment token from standard input (hidden prompt)
      --link-file <path>        Read an ellmgate://enroll link from a file only you can read
      --link-stdin              Read an ellmgate://enroll link from standard input (hidden prompt)
      --fingerprint <hex>       Expected deployment fingerprint, 32 hexadecimal characters
      --json                    Print the result as JSON
      --machine                 Act on the device-wide enrolment through the bundled engine

Enrolling and unenrolling this device need administrator rights: run these commands from an
elevated administrator shell (or as root); without it the engine refuses them.
Enrolment tokens and links are never accepted as plain arguments. Without --fingerprint the
deployment fingerprint is shown and you confirm it at the terminal; when standard input is not
a terminal, --fingerprint is required.

sign-in checks your sign-in to a Community deployment: it asks for your email and, without
showing it, your password at the terminal, and for a new password when an administrator gave
you a temporary one. It saves no sign-in; Ellmgate asks you to sign in each time it starts.
Passwords are never accepted as arguments, files or piped input.";

pub(crate) fn parse<I, S>(args: I) -> Result<Action, String>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    let args = args.into_iter().map(Into::into).collect::<Vec<String>>();
    if let Some(action) = crate::enrollment_cli::parse(&args) {
        return action.map(Action::Enrollment);
    }
    if let Some(action) = parse_keychain(&args) {
        return action;
    }
    if let Some(action) = crate::local_sign_in_cli::parse(&args) {
        return action.map(|()| Action::SignIn);
    }
    let attach_mode = first_positional(&args).is_some_and(|value| value == "attach");
    let mut options = Options::default();
    let mut positional_only = false;
    let mut saw_attach = false;
    let mut index = 0;

    while index < args.len() {
        let argument = &args[index];

        if !positional_only && argument == "--" {
            positional_only = true;
            index += 1;
            continue;
        }

        if !positional_only && matches!(argument.as_str(), "--help" | "-h") {
            return Ok(Action::Help);
        }

        if !positional_only && matches!(argument.as_str(), "--version" | "-V" | "-v") {
            return Ok(Action::Version);
        }

        if !positional_only && argument.starts_with('-') && argument != "-" {
            let (flag, inline_value) = split_flag(argument);
            match flag {
                "--continue" | "-c" if !attach_mode => {
                    reject_boolean_value(flag, inline_value)?;
                    options.continue_last = true;
                }
                "--fork" if !attach_mode => {
                    reject_boolean_value(flag, inline_value)?;
                    options.fork = true;
                }
                "--model" | "-m" if !attach_mode => {
                    options.model = Some(take_value(&args, &mut index, flag, inline_value)?);
                }
                "--prompt" if !attach_mode => {
                    options.prompt = Some(take_value(&args, &mut index, flag, inline_value)?);
                }
                "--agent" if !attach_mode => {
                    options.agent = Some(take_value(&args, &mut index, flag, inline_value)?);
                }
                "--session" | "-s" => {
                    options.session = Some(take_value(&args, &mut index, flag, inline_value)?);
                }
                "--directory" | "--dir" => {
                    set_directory(
                        &mut options,
                        take_value(&args, &mut index, flag, inline_value)?,
                    )?;
                }
                "--password" | "-p" if attach_mode => {
                    options.password = Some(take_value(&args, &mut index, flag, inline_value)?);
                }
                "--password-file" if attach_mode => {
                    options.password_file =
                        Some(take_value(&args, &mut index, flag, inline_value)?);
                }
                _ => return Err(format!("unknown option '{flag}'")),
            }
            index += 1;
            continue;
        }

        if attach_mode {
            if !saw_attach {
                if argument != "attach" {
                    return Err(format!("unexpected argument '{argument}' before 'attach'"));
                }
                saw_attach = true;
            } else if options.attach_url.is_none() {
                options.attach_url = Some(argument.clone());
            } else {
                return Err(format!("unexpected argument '{argument}'"));
            }
        } else if options.directory.is_none() {
            options.directory = Some(argument.clone());
        } else {
            return Err(format!("unexpected argument '{argument}'"));
        }

        index += 1;
    }

    if attach_mode && options.attach_url.is_none() {
        return Err("missing URL for 'attach'".to_string());
    }

    if options.password.is_some() && options.password_file.is_some() {
        return Err("use either --password or --password-file, not both".to_string());
    }

    if let Some(url) = &options.attach_url {
        validate_attach_url(url)?;
    }

    if options.fork && !options.continue_last && options.session.is_none() {
        return Err("--fork requires --continue or --session".to_string());
    }

    if let Some(model) = &options.model {
        let valid = model
            .split_once('/')
            .is_some_and(|(provider, model)| !provider.is_empty() && !model.is_empty());
        if !valid {
            return Err("--model must use the provider/model format".to_string());
        }
    }

    Ok(Action::Run(options))
}

fn parse_keychain(args: &[String]) -> Option<Result<Action, String>> {
    if args
        .iter()
        .any(|argument| argument == "--help" || argument == "-h")
    {
        return None;
    }
    if first_positional(args)? != "keychain" {
        return None;
    }
    let mut rest = args
        .iter()
        .filter(|argument| argument.as_str() != "keychain");
    let command = match rest.next().map(String::as_str) {
        None | Some("list") => KeychainCommand::List,
        Some("forget") => {
            let Some(account) = rest.next() else {
                return Some(Err("'keychain forget' requires an account".to_string()));
            };
            let mut confirmed = false;
            for argument in rest.by_ref() {
                match argument.as_str() {
                    "--yes" => confirmed = true,
                    other => {
                        return Some(Err(format!("unexpected argument '{other}'")));
                    }
                }
            }
            KeychainCommand::Forget {
                account: account.clone(),
                confirmed,
            }
        }
        Some(other) => {
            return Some(Err(format!("unknown keychain command '{other}'")));
        }
    };
    if rest.next().is_some() {
        return Some(Err("unexpected argument after 'keychain'".to_string()));
    }
    Some(Ok(Action::Keychain(command)))
}

fn first_positional(args: &[String]) -> Option<&str> {
    let mut index = 0;
    while index < args.len() {
        let argument = args[index].as_str();
        if argument == "--" {
            return None;
        }
        if argument.starts_with('-') && argument != "-" {
            let (flag, inline_value) = split_flag(argument);
            if inline_value.is_none() && flag_takes_value(flag) {
                index += 2;
            } else {
                index += 1;
            }
            continue;
        }
        return Some(argument);
    }
    None
}

fn flag_takes_value(flag: &str) -> bool {
    matches!(
        flag,
        "--model"
            | "-m"
            | "--session"
            | "-s"
            | "--prompt"
            | "--agent"
            | "--directory"
            | "--dir"
            | "--password"
            | "-p"
            | "--password-file"
    )
}

fn split_flag(argument: &str) -> (&str, Option<&str>) {
    argument
        .split_once('=')
        .map_or((argument, None), |(flag, value)| (flag, Some(value)))
}

fn reject_boolean_value(flag: &str, value: Option<&str>) -> Result<(), String> {
    if value.is_some() {
        return Err(format!("option '{flag}' does not take a value"));
    }
    Ok(())
}

fn take_value(
    args: &[String],
    index: &mut usize,
    flag: &str,
    inline_value: Option<&str>,
) -> Result<String, String> {
    let value = if let Some(value) = inline_value {
        value.to_string()
    } else {
        *index += 1;
        let value = args
            .get(*index)
            .cloned()
            .ok_or_else(|| format!("option '{flag}' requires a value"))?;
        if value.starts_with('-') && value != "-" {
            return Err(format!("option '{flag}' requires a value"));
        }
        value
    };

    if value.is_empty() {
        return Err(format!("option '{flag}' requires a value"));
    }
    Ok(value)
}

pub(crate) const UNIX_SCHEME: &str = "unix:";

fn validate_unix_socket_path(path: &str) -> Result<(), String> {
    if path.chars().any(char::is_control) {
        return Err("attach socket path must not contain control characters".to_string());
    }
    if !path.starts_with('/') {
        return Err("attach socket path must be absolute".to_string());
    }
    if cfg!(not(unix)) {
        return Err("unix socket attach is only supported on Unix".to_string());
    }
    Ok(())
}

fn validate_attach_url(url: &str) -> Result<(), String> {
    if let Some(path) = url.strip_prefix(UNIX_SCHEME) {
        return validate_unix_socket_path(path);
    }
    let authority_and_path = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .ok_or_else(|| "attach URL must be an absolute HTTP(S) URL".to_string())?;
    let authority = authority_and_path
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    if authority.is_empty() || url.chars().any(char::is_whitespace) {
        return Err("attach URL must be an absolute HTTP(S) URL".to_string());
    }
    Ok(())
}

fn set_directory(options: &mut Options, directory: String) -> Result<(), String> {
    if options.directory.is_some() {
        return Err("directory was specified more than once".to_string());
    }
    options.directory = Some(directory);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Action, KeychainCommand, Options, parse};

    fn run(args: &[&str]) -> Options {
        match parse(args.iter().copied()).expect("arguments should parse") {
            Action::Run(options) => options,
            action => panic!("expected run action, got {action:?}"),
        }
    }

    #[test]
    fn help_names_the_binary_and_only_enrolment_forms_release_builds_accept() {
        let usage: Vec<&str> = super::HELP
            .lines()
            .take_while(|line| !line.is_empty())
            .collect();
        assert!(usage.iter().all(|line| line.contains("ellmgate-tui ")));
        assert!(!super::HELP.contains("ellmgate enroll"));
        assert!(!super::HELP.contains("<ellmgate://enroll link>"));
        for flag in [
            "--link-file <path>",
            "--link-stdin [--fingerprint <hex>]",
            "--token-stdin [--fingerprint <hex>]",
        ] {
            assert!(super::HELP.contains(flag), "help omits {flag}");
        }
        assert!(super::HELP.contains("--fingerprint is required"));

        let fingerprint = "0123456789abcdef0123456789abcdef";
        let release = |args: &[&str]| {
            let owned: Vec<String> = args.iter().map(|arg| arg.to_string()).collect();
            crate::enrollment_cli::parse_enroll_with(&owned, false)
        };
        for accepted in [
            vec!["https://console.example.com", "--token-file", "token"],
            vec![
                "https://console.example.com",
                "--token-stdin",
                "--fingerprint",
                fingerprint,
            ],
            vec!["--link-file", "link"],
            vec!["--link-stdin", "--fingerprint", fingerprint],
            vec!["https://console.example.com", "--token-stdin"],
            vec!["--link-stdin"],
        ] {
            assert!(release(&accepted).is_ok(), "{accepted:?} should parse");
        }
        for refused in [
            vec!["https://console.example.com", "--token", "egt_x"],
            vec!["https://console.example.com"],
        ] {
            assert!(release(&refused).is_err(), "{refused:?} should be refused");
        }
        assert_eq!(
            release(&["ellmgate://enroll?token=x"]),
            Err(String::from(crate::enrollment_cli::POSITIONAL_LINK_REFUSED))
        );
    }

    #[test]
    fn parses_project_and_interleaved_run_options() {
        let options = run(&[
            "workspace",
            "--model",
            "openai/gpt-5",
            "-c",
            "--prompt",
            "finish this",
            "--agent",
            "build",
            "--fork",
        ]);

        assert_eq!(options.directory.as_deref(), Some("workspace"));
        assert_eq!(options.model.as_deref(), Some("openai/gpt-5"));
        assert!(options.continue_last);
        assert!(options.fork);
        assert_eq!(options.prompt.as_deref(), Some("finish this"));
        assert_eq!(options.agent.as_deref(), Some("build"));
    }

    #[test]
    fn parses_equals_values_and_directory_alias() {
        let options = run(&[
            "--model=openai/gpt-5",
            "--session=ses_123",
            "--dir=workspace",
            "--fork",
        ]);

        assert_eq!(options.directory.as_deref(), Some("workspace"));
        assert_eq!(options.model.as_deref(), Some("openai/gpt-5"));
        assert_eq!(options.session.as_deref(), Some("ses_123"));
        assert!(options.fork);
    }

    #[test]
    fn parses_attach_with_interleaved_options() {
        let options = run(&[
            "--session",
            "ses_123",
            "attach",
            "http://localhost:4096",
            "--dir",
            "workspace",
            "-p=secret",
        ]);

        assert_eq!(options.attach_url.as_deref(), Some("http://localhost:4096"));
        assert_eq!(options.directory.as_deref(), Some("workspace"));
        assert_eq!(options.session.as_deref(), Some("ses_123"));
        assert_eq!(options.password.as_deref(), Some("secret"));
    }

    #[test]
    fn attach_takes_a_password_file_but_not_alongside_a_password() {
        let options = run(&[
            "attach",
            "http://127.0.0.1:4096",
            "--password-file",
            "/run/user/1000/ellmgate-x/password",
        ]);
        assert_eq!(
            options.password_file.as_deref(),
            Some("/run/user/1000/ellmgate-x/password")
        );
        assert_eq!(options.password, None);
        let inline = run(&["attach", "http://127.0.0.1:4096", "--password-file=/tmp/p"]);
        assert_eq!(inline.password_file.as_deref(), Some("/tmp/p"));
        assert!(
            parse([
                "attach",
                "http://127.0.0.1:4096",
                "-p",
                "secret",
                "--password-file",
                "/tmp/p"
            ])
            .is_err()
        );
        assert!(parse(["--password-file", "/tmp/p"]).is_err());
    }

    #[test]
    fn positional_termination_allows_dash_prefixed_project() {
        let options = run(&["--", "--project-name"]);

        assert_eq!(options.directory.as_deref(), Some("--project-name"));
    }

    #[test]
    fn positional_termination_treats_attach_as_a_project() {
        let options = run(&["--", "attach"]);

        assert_eq!(options.directory.as_deref(), Some("attach"));
        assert_eq!(options.attach_url, None);
    }

    #[test]
    fn keychain_defaults_to_listing_and_never_removes_without_confirmation() {
        assert_eq!(
            parse(["keychain"]),
            Ok(Action::Keychain(KeychainCommand::List))
        );
        assert_eq!(
            parse(["keychain", "list"]),
            Ok(Action::Keychain(KeychainCommand::List))
        );
        assert_eq!(
            parse(["keychain", "forget", "abc"]),
            Ok(Action::Keychain(KeychainCommand::Forget {
                account: "abc".to_string(),
                confirmed: false,
            }))
        );
        assert_eq!(
            parse(["keychain", "forget", "abc", "--yes"]),
            Ok(Action::Keychain(KeychainCommand::Forget {
                account: "abc".to_string(),
                confirmed: true,
            }))
        );
        assert_eq!(
            parse(["keychain", "forget"]),
            Err("'keychain forget' requires an account".to_string())
        );
        assert_eq!(
            parse(["keychain", "wipe"]),
            Err("unknown keychain command 'wipe'".to_string())
        );
        assert_eq!(parse(["keychain", "--help"]), Ok(Action::Help));
        assert_eq!(
            run(&["--", "keychain"]).directory.as_deref(),
            Some("keychain")
        );
    }

    #[test]
    fn returns_help_and_version_actions() {
        assert_eq!(parse(["--help"]), Ok(Action::Help));
        assert_eq!(parse(["-V"]), Ok(Action::Version));
        assert_eq!(parse(["-v"]), Ok(Action::Version));
    }

    #[test]
    fn rejects_fork_without_session_selection() {
        assert_eq!(
            parse(["--fork"]),
            Err("--fork requires --continue or --session".to_string())
        );
    }

    #[test]
    fn rejects_missing_values_and_unknown_options() {
        assert_eq!(
            parse(["--model"]),
            Err("option '--model' requires a value".to_string())
        );
        assert_eq!(
            parse(["--unknown"]),
            Err("unknown option '--unknown'".to_string())
        );
        assert_eq!(
            parse(["--prompt", "--continue"]),
            Err("option '--prompt' requires a value".to_string())
        );
        assert_eq!(
            parse(["--model", "--session", "ses_123"]),
            Err("option '--model' requires a value".to_string())
        );
        assert_eq!(
            run(&["--prompt=--continue"]).prompt.as_deref(),
            Some("--continue")
        );
    }

    #[test]
    fn validates_model_format_without_restricting_nested_model_names() {
        assert_eq!(
            run(&["--model", "gateway/team/model"]).model.as_deref(),
            Some("gateway/team/model")
        );
        for model in ["provider", "/model", "provider/"] {
            assert_eq!(
                parse(["--model", model]),
                Err("--model must use the provider/model format".to_string())
            );
        }
    }

    const SOCKET_URL: &str = "unix:/run/user/1000/ellmgate-abc123/engine.sock";

    #[cfg(unix)]
    #[test]
    fn attach_accepts_an_absolute_unix_socket_url() {
        let options = run(&["attach", SOCKET_URL, "--dir", "/home/dev/project"]);

        assert_eq!(options.attach_url.as_deref(), Some(SOCKET_URL));
        assert_eq!(options.directory.as_deref(), Some("/home/dev/project"));
        assert_eq!(options.password, None);
    }

    #[cfg(not(unix))]
    #[test]
    fn attach_rejects_unix_sockets_on_platforms_without_them() {
        assert_eq!(
            parse(["attach", SOCKET_URL]),
            Err("unix socket attach is only supported on Unix".to_string())
        );
    }

    #[test]
    fn attach_rejects_relative_or_empty_unix_socket_paths() {
        for url in [
            "unix:",
            "unix:engine.sock",
            "unix:./run/engine.sock",
            "unix:../engine.sock",
            "unix:~/engine.sock",
        ] {
            assert_eq!(
                parse(["attach", url]),
                Err("attach socket path must be absolute".to_string())
            );
        }
    }

    #[test]
    fn attach_rejects_unix_socket_paths_with_control_characters() {
        for url in [
            "unix:/run/user/1000/engine\n.sock",
            "unix:/run/user/1000/engine\0.sock",
            "unix:/run/user/1000/engine\r.sock",
        ] {
            assert_eq!(
                parse(["attach", url]),
                Err("attach socket path must not contain control characters".to_string())
            );
        }
    }

    #[test]
    fn rejects_invalid_attach_forms() {
        assert_eq!(
            parse(["attach"]),
            Err("missing URL for 'attach'".to_string())
        );
        assert_eq!(
            parse(["attach", "http://localhost:4096", "--model", "x/y"]),
            Err("unknown option '--model'".to_string())
        );
        for url in [
            "",
            "localhost:4096",
            "ftp://localhost",
            "https://",
            "http://local host",
        ] {
            assert_eq!(
                parse(["attach", url]),
                Err("attach URL must be an absolute HTTP(S) URL".to_string())
            );
        }
    }
}
