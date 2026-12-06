use std::io::{BufRead, IsTerminal, Read, Write};
use std::path::PathBuf;

use crossterm::event::{Event, KeyCode, KeyEventKind, KeyModifiers};
use ellmgate_client::{
    Client, EnrollmentError, PreparedEnrollment, console_host_preview, deployment_fingerprint,
    group_fingerprint, render_status,
};
use zeroize::Zeroizing;

const MAX_TOKEN_BYTES: u64 = 4096;
pub(crate) const EXIT_OK: i32 = 0;
pub(crate) const EXIT_FAILED: i32 = 1;
pub(crate) const EXIT_USAGE: i32 = 2;
const EXIT_POLICY: i32 = 3;
const EXIT_TOKEN: i32 = 4;
const EXIT_REFUSED: i32 = 5;
const EXIT_UNAVAILABLE: i32 = 6;
const EXIT_MISMATCH: i32 = 7;
const EXIT_NOT_ELEVATED: i32 = 77;

#[derive(PartialEq, Eq)]
pub(crate) enum TokenSource {
    Link(Zeroizing<String>),
    LinkFile(PathBuf),
    LinkStdin,
    File {
        console_url: String,
        path: PathBuf,
    },
    Stdin {
        console_url: String,
    },
    Argument {
        console_url: String,
        token: Zeroizing<String>,
    },
}

impl std::fmt::Debug for TokenSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Link(_) => f.write_str("Link(..)"),
            Self::LinkFile(path) => f.debug_tuple("LinkFile").field(path).finish(),
            Self::LinkStdin => f.write_str("LinkStdin"),
            Self::File { console_url, path } => f
                .debug_struct("File")
                .field("console_url", console_url)
                .field("path", path)
                .finish(),
            Self::Stdin { console_url } => f
                .debug_struct("Stdin")
                .field("console_url", console_url)
                .finish(),
            Self::Argument { console_url, .. } => f
                .debug_struct("Argument")
                .field("console_url", console_url)
                .finish_non_exhaustive(),
        }
    }
}

pub(crate) const POSITIONAL_LINK_REFUSED: &str = "An enrolment link is never accepted as an argument because it carries the token; use --link-file <path> or --link-stdin.";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Command {
    Enroll {
        source: TokenSource,
        fingerprint: Option<String>,
        json: bool,
    },
    Machine(Vec<String>),
    Unenroll {
        yes: bool,
    },
    Status {
        json: bool,
    },
}

const COMMANDS: [&str; 3] = ["enroll", "unenroll", "enrollment"];

fn token_arguments_allowed() -> bool {
    cfg!(debug_assertions)
}

struct Flags {
    positional: Vec<String>,
    switches: Vec<String>,
    values: Vec<(String, String)>,
}

fn split(args: &[String], switches: &[&str], valued: &[&str]) -> Result<Flags, String> {
    let mut flags = Flags {
        positional: Vec::new(),
        switches: Vec::new(),
        values: Vec::new(),
    };
    let mut index = 0;
    while index < args.len() {
        let argument = args[index].as_str();
        let (name, inline) = argument
            .split_once('=')
            .filter(|_| argument.starts_with("--"))
            .map_or((argument, None), |(name, value)| (name, Some(value)));
        if valued.contains(&name) {
            let value = match inline {
                Some(value) => value.to_string(),
                None => {
                    index += 1;
                    args.get(index)
                        .filter(|value| !value.starts_with("--"))
                        .cloned()
                        .ok_or_else(|| format!("option '{name}' requires a value"))?
                }
            };
            if value.is_empty() || flags.values.iter().any(|(seen, _)| seen == name) {
                return Err(format!("option '{name}' requires a single value"));
            }
            flags.values.push((name.to_string(), value));
        } else if switches.contains(&name) && inline.is_none() {
            if flags.switches.iter().any(|seen| seen == name) {
                return Err(format!("option '{name}' was given more than once"));
            }
            flags.switches.push(name.to_string());
        } else if argument.starts_with('-') {
            return Err(format!("unknown option '{name}'"));
        } else {
            flags.positional.push(argument.to_string());
        }
        index += 1;
    }
    Ok(flags)
}

impl Flags {
    fn has(&self, name: &str) -> bool {
        self.switches.iter().any(|seen| seen == name)
    }

    fn value(&self, name: &str) -> Option<String> {
        self.values
            .iter()
            .find(|(seen, _)| seen == name)
            .map(|(_, value)| value.clone())
    }
}

fn normalized_fingerprint(raw: &str) -> Result<String, String> {
    let compact: String = raw
        .chars()
        .filter(|character| !character.is_whitespace() && *character != ':')
        .collect::<String>()
        .to_ascii_lowercase();
    if compact.len() == 32 && compact.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(compact)
    } else {
        Err(String::from(
            "--fingerprint must be 32 hexadecimal characters",
        ))
    }
}

fn link_source(flags: &Flags) -> Result<Option<TokenSource>, String> {
    match (flags.value("--link-file"), flags.has("--link-stdin")) {
        (Some(path), false) => Ok(Some(TokenSource::LinkFile(PathBuf::from(path)))),
        (None, true) => Ok(Some(TokenSource::LinkStdin)),
        (None, false) => Ok(None),
        (Some(_), true) => Err(String::from("give the link one way only")),
    }
}

fn console_source(console_url: &str, flags: &Flags) -> Result<TokenSource, String> {
    let console_url = console_url.to_string();
    match (
        flags.value("--token-file"),
        flags.has("--token-stdin"),
        flags.value("--token"),
    ) {
        (Some(path), false, None) => Ok(TokenSource::File {
            console_url,
            path: PathBuf::from(path),
        }),
        (None, true, None) => Ok(TokenSource::Stdin { console_url }),
        (None, false, Some(token)) => Ok(TokenSource::Argument {
            console_url,
            token: Zeroizing::new(token),
        }),
        (None, false, None) => Err(String::from(
            "give the token with --token-file <path> or --token-stdin; tokens are never accepted as arguments",
        )),
        _ => Err(String::from("give the token one way only")),
    }
}

fn parse_enroll(rest: &[String]) -> Result<Command, String> {
    parse_enroll_with(rest, token_arguments_allowed())
}

pub(crate) fn parse_enroll_with(rest: &[String], development: bool) -> Result<Command, String> {
    let mut valued = vec!["--token-file", "--fingerprint", "--link-file"];
    if development {
        valued.push("--token");
    }
    let flags = split(
        rest,
        &["--machine", "--json", "--token-stdin", "--link-stdin"],
        &valued,
    )?;
    if flags.has("--machine") {
        return Ok(Command::Machine(
            std::iter::once(String::from("enroll"))
                .chain(rest.iter().cloned())
                .collect(),
        ));
    }
    let fingerprint = flags
        .value("--fingerprint")
        .map(|raw| normalized_fingerprint(&raw))
        .transpose()?;
    let json = flags.has("--json");
    let link = link_source(&flags)?;
    let token_given = flags.value("--token-file").is_some()
        || flags.has("--token-stdin")
        || flags.value("--token").is_some();
    let source = match (flags.positional.as_slice(), link) {
        ([], Some(link)) if !token_given => link,
        ([target], None) if target.starts_with("ellmgate://") => {
            if !development {
                return Err(String::from(POSITIONAL_LINK_REFUSED));
            }
            if token_given {
                return Err(String::from("an enrolment link already carries its token"));
            }
            TokenSource::Link(Zeroizing::new(target.clone()))
        }
        ([target], None) => console_source(target, &flags)?,
        ([], None) => {
            return Err(String::from(
                "enroll needs an admin console URL, --link-file or --link-stdin",
            ));
        }
        _ => {
            return Err(String::from(
                "give one admin console URL or one enrolment link",
            ));
        }
    };
    Ok(Command::Enroll {
        source,
        fingerprint,
        json,
    })
}

pub(crate) fn parse(args: &[String]) -> Option<Result<Command, String>> {
    let (first, rest) = args.split_first()?;
    if !COMMANDS.contains(&first.as_str()) || args.iter().any(|arg| arg == "--help" || arg == "-h")
    {
        return None;
    }
    Some(match first.as_str() {
        "enroll" => parse_enroll(rest),
        "unenroll" => split(rest, &["--machine", "--yes"], &[]).and_then(|flags| {
            if !flags.positional.is_empty() {
                return Err(String::from("unenroll takes no arguments"));
            }
            if flags.has("--machine") {
                return Ok(Command::Machine(
                    std::iter::once(String::from("unenroll"))
                        .chain(rest.iter().cloned())
                        .collect(),
                ));
            }
            Ok(Command::Unenroll {
                yes: flags.has("--yes"),
            })
        }),
        _ => match rest.split_first() {
            Some((sub, rest)) if sub == "status" => split(rest, &["--machine", "--json"], &[])
                .and_then(|flags| {
                    if !flags.positional.is_empty() {
                        return Err(String::from("enrollment status takes no arguments"));
                    }
                    if flags.has("--machine") {
                        return Ok(Command::Machine(
                            ["enrollment", "status"]
                                .into_iter()
                                .map(String::from)
                                .chain(rest.iter().cloned())
                                .collect(),
                        ));
                    }
                    Ok(Command::Status {
                        json: flags.has("--json"),
                    })
                }),
            _ => Err(String::from("expected 'enrollment status'")),
        },
    })
}

pub(crate) fn exit_code_for(error: &EnrollmentError) -> i32 {
    match error.code.as_str() {
        "invalid_token" => EXIT_TOKEN,
        "invalid_request" | "insecure_console" => EXIT_USAGE,
        "user_enrollment_disabled" | "unenroll_forbidden" => EXIT_POLICY,
        "enrollment_refused" | "enrollment_unverified" => EXIT_REFUSED,
        "console_unavailable" => EXIT_UNAVAILABLE,
        "console_mismatch"
        | "console_misconfigured"
        | "policy_mismatch"
        | "fingerprint_mismatch" => EXIT_MISMATCH,
        "elevation_required" => EXIT_NOT_ELEVATED,
        _ => EXIT_FAILED,
    }
}

fn single_line(bytes: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(bytes).ok()?;
    let line = text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text);
    (!line.contains(['\r', '\n', ' ', '\t'])).then_some(line)
}

pub(crate) fn token_from(bytes: &[u8]) -> Option<Zeroizing<String>> {
    single_line(bytes)
        .filter(|line| line.starts_with("egt_"))
        .map(|line| Zeroizing::new(line.to_string()))
}

pub(crate) fn link_from(bytes: &[u8]) -> Option<Zeroizing<String>> {
    single_line(bytes)
        .filter(|line| line.starts_with("ellmgate://enroll?"))
        .map(|line| Zeroizing::new(line.to_string()))
}

fn read_private_file(path: &std::path::Path) -> Result<Zeroizing<Vec<u8>>, String> {
    let path = std::path::absolute(path).map_err(|_| String::from("the file path is not valid"))?;
    ellmgate_local_storage::machine_trust::read_private_user_file(&path, MAX_TOKEN_BYTES)
        .map_err(|error| format!("the file was rejected: {error}"))
}

fn read_stdin() -> Result<Zeroizing<Vec<u8>>, String> {
    let mut bytes = Zeroizing::new(Vec::new());
    std::io::stdin()
        .lock()
        .take(MAX_TOKEN_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| String::from(UNREADABLE_INPUT))?;
    if u64::try_from(bytes.len()).map_or(true, |length| length > MAX_TOKEN_BYTES) {
        return Err(String::from(INPUT_TOO_LONG));
    }
    Ok(bytes)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Entry {
    Pending,
    Done,
    Cancelled,
    TooLong,
}

pub(crate) fn hidden_entry_step(buffer: &mut String, event: &Event) -> Entry {
    let Event::Key(key) = event else {
        return Entry::Pending;
    };
    if key.kind == KeyEventKind::Release {
        return Entry::Pending;
    }
    let control =
        key.modifiers.contains(KeyModifiers::CONTROL) && !key.modifiers.contains(KeyModifiers::ALT);
    match key.code {
        KeyCode::Enter => Entry::Done,
        KeyCode::Esc => Entry::Cancelled,
        KeyCode::Char('c') if control => Entry::Cancelled,
        KeyCode::Char('d') if control => Entry::Done,
        KeyCode::Char(_) if control => Entry::Pending,
        KeyCode::Backspace => {
            buffer.pop();
            Entry::Pending
        }
        KeyCode::Char(character) => {
            let length = buffer.len() + character.len_utf8();
            if u64::try_from(length).map_or(true, |length| length > MAX_TOKEN_BYTES) {
                return Entry::TooLong;
            }
            buffer.push(character);
            Entry::Pending
        }
        _ => Entry::Pending,
    }
}

pub(crate) fn collect_hidden(
    mut next: impl FnMut() -> std::io::Result<Event>,
) -> Result<Zeroizing<Vec<u8>>, InputError> {
    let capacity = usize::try_from(MAX_TOKEN_BYTES).unwrap_or(0);
    let mut buffer = Zeroizing::new(String::with_capacity(capacity));
    loop {
        let event = next().map_err(|_| InputError::rejected(UNREADABLE_INPUT))?;
        match hidden_entry_step(&mut buffer, &event) {
            Entry::Pending => {}
            Entry::Done => return Ok(Zeroizing::new(buffer.as_bytes().to_vec())),
            Entry::Cancelled => return Err(InputError::Cancelled),
            Entry::TooLong => return Err(InputError::rejected(INPUT_TOO_LONG)),
        }
    }
}

pub(crate) fn read_hidden_line(prompt: &str) -> Result<Zeroizing<Vec<u8>>, InputError> {
    eprint!("{prompt}");
    let _ = std::io::stderr().flush();
    crossterm::terminal::enable_raw_mode()
        .map_err(|_| InputError::rejected("the terminal could not hide the input"))?;
    let entered = collect_hidden(crossterm::event::read);
    let _ = crossterm::terminal::disable_raw_mode();
    eprintln!();
    entered
}

const TOKEN_PROMPT: &str = "Paste the enrolment token and press Enter (it is not shown): ";
const LINK_PROMPT: &str = "Paste the enrolment link and press Enter (it is not shown): ";

fn read_standard_input(prompt: &str, terminal: bool) -> Result<Zeroizing<Vec<u8>>, InputError> {
    if terminal {
        read_hidden_line(prompt)
    } else {
        read_stdin().map_err(InputError::Rejected)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum InputError {
    Cancelled,
    Rejected(String),
}

impl InputError {
    fn rejected(message: &str) -> Self {
        Self::Rejected(String::from(message))
    }
}

impl From<String> for InputError {
    fn from(message: String) -> Self {
        Self::Rejected(message)
    }
}

pub(crate) const STDIN_NEEDS_FINGERPRINT: &str = "--fingerprint is required when standard input is not a terminal, because no one can confirm the deployment fingerprint; nothing was sent.";

pub(crate) fn confirmation_available(
    fingerprint: Option<&str>,
    stdin_is_terminal: bool,
) -> Result<(), &'static str> {
    if fingerprint.is_none() && !stdin_is_terminal {
        Err(STDIN_NEEDS_FINGERPRINT)
    } else {
        Ok(())
    }
}

pub(crate) enum Request {
    Link(Zeroizing<String>),
    Token {
        console_url: String,
        token: Zeroizing<String>,
    },
}

impl Request {
    fn preview_target(&self) -> &str {
        match self {
            Self::Link(link) => link,
            Self::Token { console_url, .. } => console_url,
        }
    }
}

const BAD_TOKEN: &str = "the token must be one line starting with egt_";
const BAD_LINK: &str = "the link must be one line starting with ellmgate://enroll?";
const UNREADABLE_INPUT: &str = "standard input could not be read";
const INPUT_TOO_LONG: &str = "standard input is too long";

pub(crate) fn resolve(source: &TokenSource, terminal: bool) -> Result<Request, InputError> {
    match source {
        TokenSource::Link(link) => Ok(Request::Link(link.clone())),
        TokenSource::LinkFile(path) => link_from(&read_private_file(path)?)
            .map(Request::Link)
            .ok_or_else(|| InputError::rejected(BAD_LINK)),
        TokenSource::LinkStdin => link_from(&read_standard_input(LINK_PROMPT, terminal)?)
            .map(Request::Link)
            .ok_or_else(|| InputError::rejected(BAD_LINK)),
        TokenSource::Argument { console_url, token } => Ok(Request::Token {
            console_url: console_url.clone(),
            token: token.clone(),
        }),
        TokenSource::File { console_url, path } => token_from(&read_private_file(path)?)
            .map(|token| Request::Token {
                console_url: console_url.clone(),
                token,
            })
            .ok_or_else(|| InputError::rejected(BAD_TOKEN)),
        TokenSource::Stdin { console_url } => {
            token_from(&read_standard_input(TOKEN_PROMPT, terminal)?)
                .map(|token| Request::Token {
                    console_url: console_url.clone(),
                    token,
                })
                .ok_or_else(|| InputError::rejected(BAD_TOKEN))
        }
    }
}

pub(crate) fn console_preview(request: &Request) -> Option<(String, bool)> {
    console_host_preview(request.preview_target())
}

fn ask(question: &str) -> bool {
    eprint!("{question} [y/N] ");
    let _ = std::io::stderr().flush();
    let mut answer = String::new();
    std::io::stdin().lock().read_line(&mut answer).is_ok()
        && matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

fn print_value(value: &ellmgate_client::api::enrollment::EnrollmentStatus, json: bool) {
    let text = if json {
        serde_json::to_string(value).unwrap_or_default()
    } else {
        render_status(value)
    };
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{text}");
}

pub(crate) const MISMATCH_NOTE: &str = "This device's enrolment does not match the admin console Ellmgate is set to use. Run ellmgate-tui enroll with that admin console, or ask IT.";

pub(crate) fn status_note(
    state: ellmgate_client::api::enrollment::EnrollmentState,
) -> Option<&'static str> {
    (state == ellmgate_client::api::enrollment::EnrollmentState::Mismatch).then_some(MISMATCH_NOTE)
}

pub(crate) fn configured_console_note(
    status: &ellmgate_client::api::enrollment::EnrollmentStatus,
) -> Option<String> {
    status
        .console_host
        .as_deref()
        .map(|host| format!("Ellmgate on this device is set to use the admin console at {host}; enrol with that address, or unenrol first to move to another console."))
}

async fn explain_console_mismatch(client: &Client, error: &EnrollmentError) {
    if error.code != "console_mismatch" {
        return;
    }
    if let Some(note) = client
        .enrollment_status()
        .await
        .ok()
        .as_ref()
        .and_then(configured_console_note)
    {
        eprintln!("{note}");
    }
}

fn report(error: &EnrollmentError) -> i32 {
    eprintln!("{error}");
    if let Some(seconds) = error.retry_after {
        eprintln!("Try again in {seconds} seconds.");
    }
    exit_code_for(error)
}

enum Decision {
    Confirm(String),
    Decline(i32),
}

fn decide(prepared: &PreparedEnrollment, expected: Option<&str>) -> Decision {
    let Some(fingerprint) = deployment_fingerprint(&prepared.status) else {
        eprintln!("The admin console did not return a deployment fingerprint.");
        return Decision::Decline(EXIT_FAILED);
    };
    eprintln!("Deployment fingerprint: {}", group_fingerprint(fingerprint));
    match expected {
        Some(expected) if expected == fingerprint => Decision::Confirm(fingerprint.to_string()),
        Some(_) => {
            eprintln!("The fingerprint does not match the one you expected; nothing was saved.");
            Decision::Decline(EXIT_MISMATCH)
        }
        None if std::io::stdin().is_terminal() => {
            eprintln!("Compare it with the fingerprint your administrator gave you.");
            if ask("Enrol this device?") {
                Decision::Confirm(fingerprint.to_string())
            } else {
                eprintln!("Not confirmed; nothing was saved.");
                Decision::Decline(EXIT_FAILED)
            }
        }
        None => {
            eprintln!(
                "--fingerprint is required when not attached to a terminal; nothing was saved."
            );
            Decision::Decline(EXIT_USAGE)
        }
    }
}

async fn enroll(
    client: &Client,
    source: TokenSource,
    fingerprint: Option<String>,
    json: bool,
) -> i32 {
    let request = match resolve(&source, std::io::stdin().is_terminal()) {
        Ok(request) => request,
        Err(InputError::Cancelled) => {
            eprintln!("Cancelled; nothing was sent.");
            return EXIT_FAILED;
        }
        Err(InputError::Rejected(message)) => {
            eprintln!("{message}");
            return EXIT_TOKEN;
        }
    };
    drop(source);
    let Some((host, non_ascii)) = console_preview(&request) else {
        eprintln!("The admin console address is not valid.");
        return EXIT_USAGE;
    };
    eprintln!("Admin console: {host}");
    if non_ascii {
        eprintln!(
            "warning: the address contains non-ASCII characters and is shown in its encoded form; check it carefully."
        );
    }
    let prepared = match &request {
        Request::Link(link) => client.enrollment_prepare_link(link).await,
        Request::Token { console_url, token } => {
            client.enrollment_prepare_token(console_url, token).await
        }
    };
    drop(request);
    let prepared = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            let code = report(&error);
            explain_console_mismatch(client, &error).await;
            return code;
        }
    };
    match decide(&prepared, fingerprint.as_deref()) {
        Decision::Confirm(fingerprint) => {
            match client
                .enrollment_confirm(&prepared.flow_id, &fingerprint)
                .await
            {
                Ok(change) => {
                    print_value(&change.status, json);
                    if change.restart_required {
                        eprintln!("Restart Ellmgate to start using the enrolment.");
                    }
                    EXIT_OK
                }
                Err(error) => report(&error),
            }
        }
        Decision::Decline(code) => {
            let _ = client.enrollment_cancel(&prepared.flow_id).await;
            code
        }
    }
}

pub(crate) const BUNDLED_ENGINE_MISSING: &str = "The ellmgate-engine binary installed next to ellmgate-tui was not found; run ellmgate-engine directly for machine enrolment.";

pub(crate) fn machine_engine_command(
    development: bool,
    bundled: Option<PathBuf>,
    configured: impl FnOnce() -> anyhow::Result<Vec<String>>,
) -> Result<Vec<String>, String> {
    if development {
        return configured().map_err(|error| format!("{error:#}"));
    }
    bundled
        .map(|path| vec![path.to_string_lossy().into_owned()])
        .ok_or_else(|| String::from(BUNDLED_ENGINE_MISSING))
}

async fn delegate(args: Vec<String>) -> i32 {
    let parts = match machine_engine_command(
        cfg!(debug_assertions),
        crate::sidecar::bundled_engine(),
        crate::sidecar::engine_command,
    ) {
        Ok(parts) => parts,
        Err(message) => {
            eprintln!("{message}");
            return EXIT_FAILED;
        }
    };
    let Some((program, base)) = parts.split_first() else {
        return EXIT_FAILED;
    };
    match tokio::process::Command::new(program)
        .args(base)
        .args(&args)
        .env_remove("ELLMGATE_SERVE_COMMAND")
        .status()
        .await
    {
        Ok(status) => status.code().unwrap_or(EXIT_FAILED),
        Err(_) => {
            eprintln!("The Ellmgate engine could not be started.");
            EXIT_FAILED
        }
    }
}

async fn with_engine(command: Command) -> anyhow::Result<i32> {
    let managed_dir = ellmgate_tui_core::managed_dir::user_state_dir()?;
    let sidecar = crate::sidecar::spawn(&managed_dir, None).await?;
    let client = sidecar.client(None);
    Ok(match command {
        Command::Enroll {
            source,
            fingerprint,
            json,
        } => enroll(&client, source, fingerprint, json).await,
        Command::Unenroll { yes } => unenroll::unenroll(&client, yes).await,
        Command::Status { json } => match client.enrollment_status().await {
            Ok(status) => {
                print_value(&status, json);
                if let Some(note) = status_note(status.state) {
                    eprintln!("{note}");
                }
                EXIT_OK
            }
            Err(error) => report(&error),
        },
        Command::Machine(args) => delegate(args).await,
    })
}

pub(crate) async fn run(command: Command) -> i32 {
    if let Command::Machine(args) = command {
        return delegate(args).await;
    }
    if let Command::Enroll { fingerprint, .. } = &command
        && let Err(message) =
            confirmation_available(fingerprint.as_deref(), std::io::stdin().is_terminal())
    {
        eprintln!("{message}");
        return EXIT_USAGE;
    }
    match with_engine(command).await {
        Ok(code) => code,
        Err(error) => {
            eprintln!("{error:#}");
            EXIT_FAILED
        }
    }
}

#[path = "enrollment_unenroll.rs"]
mod unenroll;

#[cfg(test)]
#[path = "enrollment_cli_tests.rs"]
mod tests;
