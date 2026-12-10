use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub(crate) struct FakeGit {
    program: PathBuf,
    calls: PathBuf,
    served: PathBuf,
    started: PathBuf,
    release: PathBuf,
}

#[cfg(windows)]
fn script(fake: &FakeGit, output: &str, gated: bool) -> String {
    let wait = if gated {
        format!(
            "for /l %%i in (1,1,15) do (\r\n  if exist \"{}\" goto released\r\n  ping -n 2 127.0.0.1 >nul\r\n)\r\nexit /b 1\r\n",
            fake.release.display()
        )
    } else {
        String::new()
    };
    format!(
        "@echo off\r\necho.>>\"{}\"\r\necho.>\"{}\"\r\n{wait}:released\r\necho.>>\"{}\"\r\necho {output}\r\n",
        fake.calls.display(),
        fake.started.display(),
        fake.served.display()
    )
}

#[cfg(not(windows))]
fn script(fake: &FakeGit, output: &str, gated: bool) -> String {
    let wait = if gated {
        format!(
            "i=0\nwhile [ ! -e '{}' ]; do\n  i=$((i+1))\n  if [ $i -gt 300 ]; then exit 1; fi\n  sleep 0.05\ndone\n",
            fake.release.display()
        )
    } else {
        String::new()
    };
    format!(
        "#!/bin/sh\necho x >> '{}'\n: > '{}'\n{wait}echo x >> '{}'\nprintf '%s\\n' '{output}'\n",
        fake.calls.display(),
        fake.started.display(),
        fake.served.display()
    )
}

#[cfg(windows)]
fn program_name() -> &'static str {
    "git.cmd"
}

#[cfg(not(windows))]
fn program_name() -> &'static str {
    "git"
}

#[cfg(unix)]
fn make_executable(program: &Path) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(program, std::fs::Permissions::from_mode(0o755))
        .unwrap_or_else(|error| panic!("{error}"));
}

#[cfg(not(unix))]
fn make_executable(_program: &Path) {}

fn line_count(path: &Path) -> usize {
    std::fs::read_to_string(path)
        .map(|text| text.lines().count())
        .unwrap_or(0)
}

impl FakeGit {
    pub(crate) fn printing(dir: &Path, output: &str) -> Self {
        Self::create(dir, output, false)
    }

    pub(crate) fn gated(dir: &Path, output: &str) -> Self {
        Self::create(dir, output, true)
    }

    fn create(dir: &Path, output: &str, gated: bool) -> Self {
        let home = dunce::simplified(dir).join("fake-git");
        std::fs::create_dir_all(&home).unwrap_or_else(|error| panic!("{error}"));
        let fake = Self {
            program: home.join(program_name()),
            calls: home.join("calls"),
            served: home.join("served"),
            started: home.join("started"),
            release: home.join("release"),
        };
        std::fs::write(&fake.program, script(&fake, output, gated))
            .unwrap_or_else(|error| panic!("{error}"));
        make_executable(&fake.program);
        fake
    }

    pub(crate) fn program(&self) -> &Path {
        &self.program
    }

    pub(crate) fn calls(&self) -> usize {
        line_count(&self.calls)
    }

    pub(crate) fn served(&self) -> usize {
        line_count(&self.served)
    }

    pub(crate) async fn released_while_pending<F: Future>(&self, work: F) -> F::Output {
        let started = self.started.clone();
        let release = self.release.clone();
        let opener = tokio::spawn(async move {
            for _ in 0..3000 {
                if started.exists() {
                    std::fs::write(&release, b"go").unwrap_or_else(|error| panic!("{error}"));
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        });
        let output = work.await;
        opener.abort();
        output
    }
}

pub(crate) fn posix_spelling(path: &Path) -> String {
    let text = dunce::simplified(path).to_string_lossy().replace('\\', "/");
    let bytes = text.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        format!(
            "/{}{}",
            char::from(bytes[0]).to_ascii_lowercase(),
            &text[2..]
        )
    } else {
        text
    }
}

pub(crate) fn native_spelling(path: &Path) -> String {
    let path = dunce::simplified(path);
    let text = path.to_string_lossy().replace('\\', "/");
    let bytes = text.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        format!(
            "{}{}",
            char::from(bytes[0]).to_ascii_uppercase(),
            &text[1..]
        )
    } else {
        path.to_string_lossy().into_owned()
    }
}
