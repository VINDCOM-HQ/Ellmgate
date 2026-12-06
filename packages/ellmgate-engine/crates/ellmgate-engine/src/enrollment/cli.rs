use std::io::{BufRead, IsTerminal, Write};
use std::path::PathBuf;

use serde_json::Value;

use super::console::resolve_admin_console;
use super::machine::{MachineEnv, MachineError, SystemEnv, machine_status, unenroll_machine};
use super::machine_attest::{AttestOptions, attest_machine, write_machine_user_keys};
use super::machine_enroll::{EnrollOptions, enroll_machine};
use super::policy::{PolicyInput, load_machine_policy};
use super::record::load_machine_record;
use super::report::render_text;
use super::service::{UserStatusInputs, user_status};

pub(crate) const EXIT_OK: i32 = 0;
pub(crate) const EXIT_USAGE: i32 = 2;

pub(crate) const USAGE: &str = "\
Usage: ellmgate-engine enroll --machine --token-file <path> [--require-tpm] [--require-mak] [--json]
       ellmgate-engine unenroll --machine [--yes]
       ellmgate-engine enrollment status [--machine] [--json]
       ellmgate-engine enrollment attest --machine [--replace] [--require-tpm] [--json]
       ellmgate-engine enrollment user-keys --machine [--json]

User enrolment needs the person at the device to confirm the deployment fingerprint;
use `ellmgate-tui enroll`, the Desktop app or the VS Code extension for it.";

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Command {
    EnrollMachine {
        token_file: PathBuf,
        json: bool,
        require_tpm: bool,
        require_mak: bool,
    },
    UnenrollMachine {
        yes: bool,
    },
    Status {
        machine: bool,
        json: bool,
    },
    AttestMachine {
        replace: bool,
        require_tpm: bool,
        json: bool,
    },
    MachineUserKeys {
        json: bool,
    },
}

fn flags(
    args: &[String],
    allowed: &[&str],
    with_value: &[&str],
) -> Result<Vec<(String, Option<String>)>, String> {
    let mut parsed = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let argument = &args[index];
        if with_value.contains(&argument.as_str()) {
            let value = args
                .get(index + 1)
                .filter(|value| !value.is_empty() && !value.starts_with("--"))
                .ok_or_else(|| format!("option '{argument}' requires a value"))?;
            parsed.push((argument.clone(), Some(value.clone())));
            index += 2;
            continue;
        }
        if !allowed.contains(&argument.as_str()) {
            return Err(format!("unexpected argument at position {}", index + 1));
        }
        if parsed.iter().any(|(name, _)| name == argument) {
            return Err(format!("option '{argument}' was given more than once"));
        }
        parsed.push((argument.clone(), None));
        index += 1;
    }
    Ok(parsed)
}

fn has(parsed: &[(String, Option<String>)], name: &str) -> bool {
    parsed.iter().any(|(flag, _)| flag == name)
}

pub(crate) fn parse(args: &[String]) -> Option<Result<Command, String>> {
    let (first, rest) = args.split_first()?;
    let parsed = match first.as_str() {
        "enroll" => flags(
            rest,
            &["--machine", "--json", "--require-tpm", "--require-mak"],
            &["--token-file"],
        )
        .and_then(|parsed| {
            if !has(&parsed, "--machine") {
                return Err(String::from(
                    "the engine CLI enrols machines only; add --machine or use ellmgate-tui enroll",
                ));
            }
            let mut files = parsed
                .iter()
                .filter(|(name, _)| name == "--token-file")
                .filter_map(|(_, value)| value.clone());
            match (files.next(), files.next()) {
                (Some(path), None) => Ok(Command::EnrollMachine {
                    token_file: PathBuf::from(path),
                    json: has(&parsed, "--json"),
                    require_tpm: has(&parsed, "--require-tpm"),
                    require_mak: has(&parsed, "--require-mak"),
                }),
                (None, _) => Err(String::from("--token-file is required")),
                (Some(_), Some(_)) => Err(String::from("--token-file was given more than once")),
            }
        }),
        "unenroll" => flags(rest, &["--machine", "--yes"], &[]).and_then(|parsed| {
            if !has(&parsed, "--machine") {
                return Err(String::from(
                    "the engine CLI unenrols machines only; add --machine or use ellmgate-tui unenroll",
                ));
            }
            Ok(Command::UnenrollMachine {
                yes: has(&parsed, "--yes"),
            })
        }),
        "enrollment" => match rest.split_first() {
            Some((sub, rest)) if sub == "status" => {
                flags(rest, &["--machine", "--json"], &[]).map(|parsed| Command::Status {
                    machine: has(&parsed, "--machine"),
                    json: has(&parsed, "--json"),
                })
            }
            Some((sub, rest)) if sub == "attest" => flags(
                rest,
                &["--machine", "--replace", "--require-tpm", "--json"],
                &[],
            )
            .and_then(|parsed| {
                if !has(&parsed, "--machine") {
                    return Err(String::from("attestation is machine scope only; add --machine"));
                }
                Ok(Command::AttestMachine {
                    replace: has(&parsed, "--replace"),
                    require_tpm: has(&parsed, "--require-tpm"),
                    json: has(&parsed, "--json"),
                })
            }),
            Some((sub, rest)) if sub == "user-keys" => {
                flags(rest, &["--machine", "--json"], &[]).and_then(|parsed| {
                    if !has(&parsed, "--machine") {
                        return Err(String::from(
                            "the user-keys document is machine scope only; add --machine",
                        ));
                    }
                    Ok(Command::MachineUserKeys {
                        json: has(&parsed, "--json"),
                    })
                })
            }
            _ => Err(String::from(
                "expected 'enrollment status', 'enrollment attest' or 'enrollment user-keys'",
            )),
        },
        _ => return None,
    };
    Some(parsed)
}

fn print_status(status: &Value, json: bool) {
    let mut stdout = std::io::stdout().lock();
    let text = if json {
        status.to_string()
    } else {
        render_text(status)
    };
    let _ = writeln!(stdout, "{text}");
}

fn fail(error: MachineError) -> i32 {
    eprintln!("{}", error.message());
    error.exit_code()
}

fn confirmed_interactively() -> bool {
    eprint!("Unenrol this machine from its Ellmgate deployment? Type 'yes' to continue: ");
    let _ = std::io::stderr().flush();
    let mut answer = String::new();
    std::io::stdin().lock().read_line(&mut answer).is_ok() && answer.trim() == "yes"
}

const TRUST_SET_ASIDE_NOTE: &str = "This device is not enrolled for the current user because its local trust data could not be opened and was set aside. If the admin console still lists this device, ask your IT administrator to revoke it; run `ellmgate-tui enroll` to enrol again.";

fn trust_set_aside_note(status: &Value, set_aside: bool) -> Option<&'static str> {
    let unenrolled = status.get("state").and_then(Value::as_str) == Some("unenrolled");
    (unenrolled && set_aside).then_some(TRUST_SET_ASIDE_NOTE)
}

fn trust_store_set_aside() -> bool {
    let console = resolve_admin_console().ok().flatten();
    crate::config_trust::trust_set_aside_without_enrolment(console.as_ref())
}

fn user_scope_status() -> Value {
    let console = resolve_admin_console().ok().flatten();
    let now = crate::clock::now_ms() / 1000;
    let policy = console
        .as_ref()
        .map_or(PolicyInput::Absent, load_machine_policy);
    let machine_record = console
        .as_ref()
        .and_then(|console| load_machine_record(console, now).verified());
    let enrolled_console = super::enrolled_console::user_enrolled_console();
    let unenrolled = || serde_json::json!({ "state": "unenrolled" });
    crate::config_trust::trust_store()
        .ok()
        .and_then(|store| {
            user_status(
                &store,
                UserStatusInputs {
                    console: console.as_ref(),
                    policy: &policy,
                    machine_record,
                    now_seconds: now,
                    enrolled_console: enrolled_console.as_deref(),
                },
            )
            .ok()
            .and_then(|status| serde_json::to_value(status).ok())
        })
        .unwrap_or_else(unenrolled)
}

fn report(result: Result<Value, MachineError>, json: bool) -> i32 {
    match result {
        Ok(status) => {
            print_status(&status, json);
            EXIT_OK
        }
        Err(error) => fail(error),
    }
}

pub(in crate::enrollment) async fn run(command: Command, env: &dyn MachineEnv) -> i32 {
    match command {
        Command::EnrollMachine {
            token_file,
            json,
            require_tpm,
            require_mak,
        } => report(
            enroll_machine(
                env,
                &token_file,
                EnrollOptions {
                    require_tpm,
                    require_mak,
                },
            )
            .await,
            json,
        ),
        Command::AttestMachine {
            replace,
            require_tpm,
            json,
        } => report(
            attest_machine(
                env,
                AttestOptions {
                    replace,
                    require_tpm,
                },
            )
            .await,
            json,
        ),
        Command::MachineUserKeys { json } => report(write_machine_user_keys(env), json),
        Command::UnenrollMachine { yes } => {
            if !yes {
                if !std::io::stdin().is_terminal() {
                    eprintln!("--yes is required when not attached to a terminal");
                    return EXIT_USAGE;
                }
                if !confirmed_interactively() {
                    eprintln!("Not confirmed; nothing was changed.");
                    return EXIT_USAGE;
                }
            }
            match unenroll_machine(env).await {
                Ok(outcome) => {
                    if !outcome.removed {
                        eprintln!("This machine had no enrolment record; nothing was removed.");
                    } else if !outcome.console_notified {
                        eprintln!(
                            "warning: the machine record was removed but the admin console could not be notified; revoke the device in the console."
                        );
                    }
                    EXIT_OK
                }
                Err(error) => fail(error),
            }
        }
        Command::Status {
            machine: true,
            json,
        } => {
            print_status(&machine_status(env), json);
            EXIT_OK
        }
        Command::Status {
            machine: false,
            json,
        } => {
            let status = user_scope_status();
            print_status(&status, json);
            if let Some(note) = trust_set_aside_note(&status, trust_store_set_aside()) {
                eprintln!("{note}");
            }
            EXIT_OK
        }
    }
}

pub(crate) async fn dispatch(args: &[String]) -> Option<i32> {
    match parse(args)? {
        Ok(command) => Some(run(command, &SystemEnv).await),
        Err(message) => {
            eprintln!("{message}\n\n{USAGE}");
            Some(EXIT_USAGE)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn the_mdm_contract_commands_parse() {
        assert_eq!(
            parse(&args(&["enroll", "--machine", "--token-file", "C:\\t.txt"])),
            Some(Ok(Command::EnrollMachine {
                token_file: PathBuf::from("C:\\t.txt"),
                json: false,
                require_tpm: false,
                require_mak: false,
            }))
        );
        assert_eq!(
            parse(&args(&[
                "enroll",
                "--token-file",
                "/t",
                "--machine",
                "--json"
            ])),
            Some(Ok(Command::EnrollMachine {
                token_file: PathBuf::from("/t"),
                json: true,
                require_tpm: false,
                require_mak: false,
            }))
        );
        assert_eq!(
            parse(&args(&[
                "enroll",
                "--machine",
                "--token-file",
                "/t",
                "--require-tpm",
                "--require-mak"
            ])),
            Some(Ok(Command::EnrollMachine {
                token_file: PathBuf::from("/t"),
                json: false,
                require_tpm: true,
                require_mak: true,
            }))
        );
        assert_eq!(
            parse(&args(&[
                "enrollment",
                "attest",
                "--machine",
                "--replace",
                "--require-tpm",
                "--json"
            ])),
            Some(Ok(Command::AttestMachine {
                replace: true,
                require_tpm: true,
                json: true
            }))
        );
        assert_eq!(
            parse(&args(&["enrollment", "attest", "--machine"])),
            Some(Ok(Command::AttestMachine {
                replace: false,
                require_tpm: false,
                json: false
            }))
        );
        assert_eq!(
            parse(&args(&["enrollment", "user-keys", "--machine", "--json"])),
            Some(Ok(Command::MachineUserKeys { json: true }))
        );
        assert_eq!(
            parse(&args(&["unenroll", "--machine", "--yes"])),
            Some(Ok(Command::UnenrollMachine { yes: true }))
        );
        assert_eq!(
            parse(&args(&["enrollment", "status", "--machine", "--json"])),
            Some(Ok(Command::Status {
                machine: true,
                json: true
            }))
        );
        assert_eq!(
            parse(&args(&["enrollment", "status"])),
            Some(Ok(Command::Status {
                machine: false,
                json: false
            }))
        );
    }

    #[test]
    fn an_unenrolled_status_after_the_trust_store_was_set_aside_says_why() {
        let unenrolled = serde_json::json!({ "state": "unenrolled" });
        let enrolled = serde_json::json!({ "state": "enrolled" });
        assert_eq!(
            trust_set_aside_note(&unenrolled, true),
            Some(TRUST_SET_ASIDE_NOTE)
        );
        assert_eq!(trust_set_aside_note(&unenrolled, false), None);
        assert_eq!(trust_set_aside_note(&enrolled, true), None);
        assert!(TRUST_SET_ASIDE_NOTE.contains("ellmgate-tui enroll"));
    }

    #[test]
    fn anything_else_is_a_usage_error_or_not_a_cli_command() {
        assert_eq!(parse(&args(&[])), None);
        assert_eq!(parse(&args(&["--port", "4096"])), None);
        assert_eq!(parse(&args(&["debug", "config"])), None);
        for invalid in [
            vec!["enroll", "--machine"],
            vec!["enroll", "--token-file", "/t"],
            vec!["enroll", "--machine", "--token-file"],
            vec![
                "enroll",
                "--machine",
                "--token-file",
                "/a",
                "--token-file",
                "/b",
            ],
            vec!["enroll", "--machine", "--token", "egt_x.y"],
            vec!["unenroll", "--yes"],
            vec!["unenroll", "--machine", "--machine"],
            vec!["enrollment"],
            vec!["enrollment", "show"],
            vec!["enrollment", "status", "--verbose"],
            vec!["enrollment", "attest"],
            vec!["enrollment", "attest", "--machine", "--machine"],
            vec!["enrollment", "attest", "--machine", "--yes"],
            vec!["enrollment", "user-keys"],
            vec!["enrollment", "user-keys", "--machine", "--replace"],
            vec!["enroll", "--machine", "--token-file", "/t", "--replace"],
        ] {
            if let Some(Err(message)) = parse(&args(&invalid)) {
                assert!(!message.contains("egt_"), "{message}");
                assert!(!message.contains("--verbose"), "{message}");
            }
            assert!(
                matches!(parse(&args(&invalid)), Some(Err(_))),
                "{invalid:?} should be a usage error"
            );
        }
    }
}
