#![cfg(test)]

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

pub(crate) fn install_executable_out_of_process(path: &Path, script: &str) {
    let mut writer = Command::new("/bin/sh")
        .args(["-c", "umask 077 && cat > \"$1\" && chmod 0755 \"$1\"", "sh"])
        .arg(path)
        .stdin(Stdio::piped())
        .spawn()
        .expect("spawn the mock helper writer");
    writer
        .stdin
        .take()
        .expect("writer stdin")
        .write_all(script.as_bytes())
        .expect("send the mock helper script");
    assert!(
        writer
            .wait()
            .expect("wait for the mock helper writer")
            .success(),
        "the mock helper writer failed"
    );
}
