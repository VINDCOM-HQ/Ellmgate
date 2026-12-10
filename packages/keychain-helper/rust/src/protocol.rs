use std::fmt;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

pub const HELPER_NOT_FOUND_EXIT: i32 = 4;

#[derive(Debug)]
pub enum HelperError {
    Spawn(String),
    Rejected { command: &'static str, code: i32 },
    Untrusted(crate::TrustFailure),
}

impl fmt::Display for HelperError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Spawn(detail) => {
                write!(
                    formatter,
                    "the macOS keychain helper could not run: {detail}"
                )
            }
            Self::Rejected { command, code } => write!(
                formatter,
                "the macOS keychain helper refused to {command} (exit {code})"
            ),
            Self::Untrusted(failure) => formatter.write_str(failure.reason()),
        }
    }
}

impl std::error::Error for HelperError {}

pub struct HelperRun {
    pub code: i32,
    pub stdout: Vec<u8>,
}

pub fn run(binary: &Path, args: &[&str], stdin_data: Option<&[u8]>) -> Result<HelperRun, String> {
    let mut child = Command::new(binary)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    match stdin_data {
        Some(data) => {
            let mut stdin = child
                .stdin
                .take()
                .ok_or_else(|| String::from("no stdin pipe"))?;
            let write_result = stdin.write_all(data);
            drop(stdin);
            if let Err(error) = write_result
                && error.kind() != std::io::ErrorKind::BrokenPipe
            {
                let _ = child.wait();
                return Err(error.to_string());
            }
        }
        None => drop(child.stdin.take()),
    }
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    Ok(HelperRun {
        code: output.status.code().unwrap_or(-1),
        stdout: output.stdout,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::path::PathBuf;

    #[cfg(unix)]
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-helper-protocol-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch directory");
        dir
    }

    #[cfg(unix)]
    fn mock_helper(dir: &Path, body: &str) -> PathBuf {
        let path = dir.join("ellmgate-keychain-helper");
        crate::test_executable::install_executable_out_of_process(
            &path,
            &format!("#!/bin/sh\n{body}\n"),
        );
        path
    }

    #[cfg(unix)]
    #[test]
    fn mock_helpers_written_while_other_threads_spawn_still_run() {
        let workers: Vec<_> = (0..8)
            .map(|worker| {
                std::thread::spawn(move || {
                    (0..12)
                        .map(|round| {
                            let dir = scratch(&format!("busy-{worker}-{round}"));
                            let helper = mock_helper(&dir, "printf 'seen'; exit 0");
                            let outcome = run(&helper, &["load", "svc", "acct"], None)
                                .map(|run| (run.code, run.stdout));
                            let _ = std::fs::remove_dir_all(&dir);
                            outcome
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        for worker in workers {
            for outcome in worker.join().expect("worker thread") {
                assert_eq!(outcome, Ok((0, b"seen".to_vec())));
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_exit_code_and_stdout_are_returned_verbatim() {
        let dir = scratch("stdout");
        let helper = mock_helper(&dir, "printf 'abc'; exit 0");
        let run = run(&helper, &["load", "svc", "acct"], None).expect("run");
        assert_eq!(run.code, 0);
        assert_eq!(run.stdout, b"abc".to_vec());
    }

    #[cfg(unix)]
    #[test]
    fn a_not_found_exit_is_surfaced_rather_than_treated_as_a_failure_to_run() {
        let dir = scratch("missing");
        let helper = mock_helper(&dir, "exit 4");
        let run = run(&helper, &["load", "svc", "acct"], None).expect("run");
        assert_eq!(run.code, HELPER_NOT_FOUND_EXIT);
        assert!(run.stdout.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_helper_that_closes_stdin_keeps_its_exit_code() {
        let dir = scratch("closed-stdin");
        let helper = mock_helper(&dir, "exit 3");
        for _ in 0..32 {
            let run = run(&helper, &["store", "svc", "acct"], Some(b"secret")).expect("run");
            assert_eq!(run.code, 3);
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_secret_reaches_the_helper_over_stdin_and_never_over_argv() {
        let dir = scratch("stdin");
        let capture = dir.join("stdin-capture");
        let argv = dir.join("argv-capture");
        let helper = mock_helper(
            &dir,
            &format!(
                "printf '%s' \"$*\" > '{}'\ncat > '{}'\nexit 0",
                argv.display(),
                capture.display()
            ),
        );
        let run = run(&helper, &["store", "svc", "acct"], Some(b"the-secret")).expect("run");
        assert_eq!(run.code, 0);
        assert_eq!(
            std::fs::read(&capture).expect("captured stdin"),
            b"the-secret".to_vec()
        );
        let recorded_argv = std::fs::read_to_string(&argv).expect("captured argv");
        assert_eq!(recorded_argv, "store svc acct");
        assert!(!recorded_argv.contains("the-secret"));
    }

    #[test]
    fn a_binary_that_cannot_be_spawned_is_an_error_not_a_silent_success() {
        let absent = std::env::temp_dir().join("ellmgate-keychain-helper-absent");
        let _ = std::fs::remove_file(&absent);
        assert!(run(&absent, &["load", "svc", "acct"], None).is_err());
    }
}
