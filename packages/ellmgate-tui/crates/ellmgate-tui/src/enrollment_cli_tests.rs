use super::*;
use zeroize::Zeroizing;

const TOKEN: &str =
    "egt_3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

fn parsed(args: &[&str]) -> Option<Result<Command, String>> {
    let args: Vec<String> = args.iter().map(|value| value.to_string()).collect();
    parse(&args)
}

#[test]
fn user_enrolment_takes_a_link_or_a_console_with_a_private_token_source() {
    assert_eq!(
        parsed(&[
            "enroll",
            "https://console.example.com",
            "--token-file",
            "token.txt"
        ]),
        Some(Ok(Command::Enroll {
            source: TokenSource::File {
                console_url: String::from("https://console.example.com"),
                path: PathBuf::from("token.txt"),
            },
            fingerprint: None,
            json: false,
        }))
    );
    assert_eq!(
        parsed(&[
            "enroll",
            "https://console.example.com",
            "--token-stdin",
            "--fingerprint",
            "56E1 4D7E 3CB7 B2C6 3D51 1ACF 3870 4003",
            "--json"
        ]),
        Some(Ok(Command::Enroll {
            source: TokenSource::Stdin {
                console_url: String::from("https://console.example.com"),
            },
            fingerprint: Some(String::from("56e14d7e3cb7b2c63d511acf38704003")),
            json: true,
        }))
    );
    let link = format!("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token={TOKEN}");
    assert_eq!(
        parsed(&["enroll", &link]),
        Some(Ok(Command::Enroll {
            source: TokenSource::Link(Zeroizing::new(link.clone())),
            fingerprint: None,
            json: false,
        }))
    );
}

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

#[test]
fn a_link_carrying_a_token_is_never_accepted_as_an_argument_in_release_builds() {
    let link = format!("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token={TOKEN}");
    let refused = parse_enroll_with(&args(&[&link]), false).expect_err("refused");
    assert_eq!(refused, POSITIONAL_LINK_REFUSED);
    assert!(!refused.contains("egt_"));
    assert_eq!(
        parse_enroll_with(&args(&["--link-file", "link.txt"]), false),
        Ok(Command::Enroll {
            source: TokenSource::LinkFile(PathBuf::from("link.txt")),
            fingerprint: None,
            json: false,
        })
    );
    assert_eq!(
        parse_enroll_with(
            &args(&[
                "--link-stdin",
                "--fingerprint",
                "56e14d7e3cb7b2c63d511acf38704003"
            ]),
            false
        ),
        Ok(Command::Enroll {
            source: TokenSource::LinkStdin,
            fingerprint: Some(String::from("56e14d7e3cb7b2c63d511acf38704003")),
            json: false,
        })
    );
    assert_eq!(
        parse_enroll_with(&args(&["--link-stdin"]), false),
        Ok(Command::Enroll {
            source: TokenSource::LinkStdin,
            fingerprint: None,
            json: false,
        })
    );
    for invalid in [
        vec![
            "--link-file",
            "a",
            "--link-stdin",
            "--fingerprint",
            "56e14d7e3cb7b2c63d511acf38704003",
        ],
        vec!["https://console.example.com", "--link-file", "a"],
        vec!["--link-file", "a", "--token-file", "b"],
    ] {
        assert!(
            parse_enroll_with(&args(&invalid), false).is_err(),
            "{invalid:?}"
        );
    }
    assert!(
        parse_enroll_with(
            &args(&["https://console.example.com", "--token", TOKEN]),
            false
        )
        .is_err()
    );
    let shown = format!(
        "{:?}",
        parse_enroll_with(&args(&[&link]), true).expect("development link")
    );
    assert!(!shown.contains("egt_"), "{shown}");
}

#[test]
fn link_and_token_input_must_be_one_line() {
    let link = format!("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token={TOKEN}");
    assert_eq!(
        link_from(format!("{link}\n").as_bytes()).map(|value| value.to_string()),
        Some(link.clone())
    );
    assert_eq!(link_from(b"https://console.example.com"), None);
    assert_eq!(link_from(format!("{link}\nsecond").as_bytes()), None);
}

#[test]
fn machine_commands_run_only_the_bundled_engine_in_release_builds() {
    let bundled = PathBuf::from("C:\\Program Files\\Ellmgate\\ellmgate-engine.exe");
    assert_eq!(
        machine_engine_command(false, Some(bundled.clone()), || Ok(vec![String::from(
            "evil"
        )])),
        Ok(vec![bundled.to_string_lossy().into_owned()])
    );
    assert_eq!(
        machine_engine_command(false, None, || Ok(vec![String::from("evil")])),
        Err(String::from(BUNDLED_ENGINE_MISSING))
    );
    assert_eq!(
        machine_engine_command(true, None, || Ok(vec![String::from("dev-engine")])),
        Ok(vec![String::from("dev-engine")])
    );
}

#[test]
fn tokens_are_never_taken_from_plain_arguments_in_release_builds() {
    let result = parsed(&["enroll", "https://console.example.com", "--token", TOKEN]);
    if cfg!(debug_assertions) {
        assert!(matches!(
            result,
            Some(Ok(Command::Enroll {
                source: TokenSource::Argument { .. },
                ..
            }))
        ));
    } else {
        assert!(matches!(result, Some(Err(_))));
    }
    for invalid in [
        vec!["enroll"],
        vec!["enroll", "https://console.example.com"],
        vec![
            "enroll",
            "https://console.example.com",
            "--token-file",
            "a",
            "--token-stdin",
        ],
        vec![
            "enroll",
            "ellmgate://enroll?console=x#token=y",
            "--token-file",
            "a",
        ],
        vec![
            "enroll",
            "https://console.example.com",
            "--token-file",
            "a",
            "--fingerprint",
            "zz",
        ],
        vec!["enroll", "a", "b", "--token-file", "t"],
        vec!["unenroll", "extra"],
        vec!["unenroll", "--force"],
        vec!["enrollment"],
        vec!["enrollment", "status", "now"],
    ] {
        assert!(
            matches!(parsed(&invalid), Some(Err(_))),
            "{invalid:?} should be a usage error"
        );
    }
}

#[test]
fn machine_commands_are_delegated_to_the_engine_unchanged() {
    assert_eq!(
        parsed(&["enroll", "--machine", "--token-file", "C:\\t.txt"]),
        Some(Ok(Command::Machine(vec![
            String::from("enroll"),
            String::from("--machine"),
            String::from("--token-file"),
            String::from("C:\\t.txt"),
        ])))
    );
    assert_eq!(
        parsed(&["unenroll", "--machine", "--yes"]),
        Some(Ok(Command::Machine(vec![
            String::from("unenroll"),
            String::from("--machine"),
            String::from("--yes"),
        ])))
    );
    assert_eq!(
        parsed(&["enrollment", "status", "--machine", "--json"]),
        Some(Ok(Command::Machine(vec![
            String::from("enrollment"),
            String::from("status"),
            String::from("--machine"),
            String::from("--json"),
        ])))
    );
    assert_eq!(
        parsed(&["unenroll", "--yes"]),
        Some(Ok(Command::Unenroll { yes: true }))
    );
    assert_eq!(
        parsed(&["enrollment", "status", "--json"]),
        Some(Ok(Command::Status { json: true }))
    );
}

#[test]
fn other_invocations_are_left_to_the_regular_parser() {
    assert_eq!(parsed(&[]), None);
    assert_eq!(parsed(&["workspace"]), None);
    assert_eq!(parsed(&["enroll", "--help"]), None);
    assert_eq!(parsed(&["keychain", "list"]), None);
    assert!(matches!(
        crate::cli::parse(["enrollment", "status"]),
        Ok(crate::cli::Action::Enrollment(Command::Status {
            json: false
        }))
    ));
}

#[test]
fn token_input_must_be_one_line() {
    let line = |bytes: &[u8]| token_from(bytes).map(|value| value.to_string());
    assert_eq!(line(TOKEN.as_bytes()).as_deref(), Some(TOKEN));
    assert_eq!(
        line(format!("{TOKEN}\r\n").as_bytes()).as_deref(),
        Some(TOKEN)
    );
    assert_eq!(token_from(format!("{TOKEN}\n\n").as_bytes()), None);
    assert_eq!(token_from(format!(" {TOKEN}").as_bytes()), None);
    assert_eq!(token_from(b"not-a-token"), None);
}

#[test]
fn engine_error_codes_map_to_the_documented_exit_codes() {
    let code = |name: &str| {
        exit_code_for(&EnrollmentError {
            status: 400,
            code: name.to_string(),
            retry_after: None,
        })
    };
    assert_eq!(code("invalid_token"), 4);
    assert_eq!(code("enrollment_refused"), 5);
    assert_eq!(code("enrollment_unverified"), 5);
    assert_eq!(code("console_unavailable"), 6);
    assert_eq!(code("policy_mismatch"), 7);
    assert_eq!(code("fingerprint_mismatch"), 7);
    assert_eq!(code("console_mismatch"), 7);
    assert_eq!(code("user_enrollment_disabled"), 3);
    assert_eq!(code("elevation_required"), 77);
    assert_eq!(code("invalid_request"), 2);
    assert_eq!(code("storage_unavailable"), 1);
}

#[test]
fn the_console_host_is_shown_before_any_network_call() {
    assert_eq!(
        console_preview(&Request::Token {
            console_url: String::from("https://Console.example.com:8443"),
            token: Zeroizing::new(String::from(TOKEN)),
        }),
        Some((String::from("console.example.com:8443"), false))
    );
    assert_eq!(
        console_preview(&Request::Link(Zeroizing::new(String::from(
            "ellmgate://enroll?x=1"
        )))),
        None
    );
}

fn press(code: crossterm::event::KeyCode) -> Event {
    Event::Key(crossterm::event::KeyEvent::new(
        code,
        crossterm::event::KeyModifiers::NONE,
    ))
}

fn control(character: char) -> Event {
    Event::Key(crossterm::event::KeyEvent::new(
        crossterm::event::KeyCode::Char(character),
        crossterm::event::KeyModifiers::CONTROL,
    ))
}

fn typed(text: &str) -> Vec<Event> {
    text.chars()
        .map(|character| press(crossterm::event::KeyCode::Char(character)))
        .collect()
}

fn collected(events: Vec<Event>) -> Result<String, InputError> {
    let mut queue = events.into_iter();
    collect_hidden(|| {
        queue
            .next()
            .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::UnexpectedEof))
    })
    .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

#[test]
fn a_token_typed_or_pasted_at_a_terminal_is_read_up_to_enter_without_echo() {
    let events = typed(TOKEN)
        .into_iter()
        .chain([press(crossterm::event::KeyCode::Enter)])
        .chain(typed("ignored"))
        .collect();
    assert_eq!(collected(events), Ok(String::from(TOKEN)));
    let release = Event::Key(crossterm::event::KeyEvent::new_with_kind(
        crossterm::event::KeyCode::Char('x'),
        crossterm::event::KeyModifiers::NONE,
        crossterm::event::KeyEventKind::Release,
    ));
    let corrected = typed("egt_ab")
        .into_iter()
        .chain([
            release,
            press(crossterm::event::KeyCode::Backspace),
            control('v'),
            press(crossterm::event::KeyCode::Char('c')),
            control('d'),
        ])
        .collect();
    assert_eq!(collected(corrected), Ok(String::from("egt_ac")));
}

#[test]
fn terminal_entry_can_be_cancelled_and_is_bounded() {
    assert_eq!(
        collected(typed("egt_").into_iter().chain([control('c')]).collect()),
        Err(InputError::Cancelled)
    );
    assert_eq!(
        collected(vec![press(crossterm::event::KeyCode::Esc)]),
        Err(InputError::Cancelled)
    );
    let too_long = usize::try_from(MAX_TOKEN_BYTES).unwrap_or(0) + 1;
    assert_eq!(
        collected(typed(&"a".repeat(too_long))),
        Err(InputError::Rejected(String::from(
            "standard input is too long"
        )))
    );
    assert_eq!(
        collected(typed("egt_")),
        Err(InputError::Rejected(String::from(
            "standard input could not be read"
        )))
    );
}

#[test]
fn without_a_terminal_an_expected_fingerprint_is_required_before_anything_is_sent() {
    let fingerprint = "56e14d7e3cb7b2c63d511acf38704003";
    assert_eq!(confirmation_available(None, true), Ok(()));
    assert_eq!(confirmation_available(Some(fingerprint), false), Ok(()));
    assert_eq!(confirmation_available(Some(fingerprint), true), Ok(()));
    assert_eq!(
        confirmation_available(None, false),
        Err(STDIN_NEEDS_FINGERPRINT)
    );
    assert!(!STDIN_NEEDS_FINGERPRINT.contains("egt_"));
}

#[test]
fn a_mismatched_enrolment_explains_itself_and_names_the_configured_console() {
    use ellmgate_client::api::enrollment::{EnrollmentState, EnrollmentStatus};
    assert_eq!(status_note(EnrollmentState::Mismatch), Some(MISMATCH_NOTE));
    for state in [
        EnrollmentState::Enrolled,
        EnrollmentState::Unenrolled,
        EnrollmentState::Revoked,
        EnrollmentState::Pending,
    ] {
        assert_eq!(status_note(state), None);
    }
    let status = EnrollmentStatus {
        state: EnrollmentState::Mismatch,
        console_host: Some(String::from("127.0.0.1:5000")),
        console_url: None,
        deployment_fingerprint: None,
        enrollment_id: None,
        enrolled_at: None,
        source: None,
        kid: None,
        recovery_kid: None,
        user_key: None,
    };
    let note = configured_console_note(&status).expect("note");
    assert!(note.contains("127.0.0.1:5000"), "{note}");
    assert_eq!(
        configured_console_note(&EnrollmentStatus {
            console_host: None,
            ..status
        }),
        None
    );
}
