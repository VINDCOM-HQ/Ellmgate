#![cfg(windows)]

mod common;

use std::process::Command;

use common::{describe, skip_without_accounts, Scratch};

#[test]
fn a_read_path_that_is_a_drive_or_holds_a_protected_folder_is_refused_before_anything_runs() {
    let scratch = Scratch::new("read-covering");
    let managed = scratch.root.join("checks").join("managed");
    std::fs::create_dir_all(&managed).unwrap();
    let checks = scratch.root.join("checks");
    let profile = std::env::var("USERPROFILE").expect("USERPROFILE is set");
    let drive = format!("{}\\", &profile[..2]);
    for read in [drive.as_str(), checks.to_str().unwrap()] {
        let output = scratch.run(
            "workspace",
            "cmd.exe",
            &[
                "--protected-path",
                managed.to_str().unwrap(),
                "--read-path",
                read,
            ],
            "echo ran>ran.txt",
        );
        let context = format!("{read}\n{}", describe(&output));
        assert_eq!(output.status.code(), Some(3), "{context}");
        assert!(!scratch.workspace.join("ran.txt").exists(), "{context}");
    }
}

#[test]
fn a_sandbox_account_reads_a_private_read_path_and_cannot_write_it() {
    if skip_without_accounts("a_sandbox_account_reads_a_private_read_path_and_cannot_write_it") {
        return;
    }
    let scratch = Scratch::new("read-path");
    let checks = scratch.root.join("harness-checks");
    let run = checks.join("harness-check-0123");
    std::fs::create_dir_all(&run).unwrap();
    let script = run.join("lint.cmd");
    std::fs::write(&script, "@echo check-script-ran\r\n").unwrap();
    let user = std::env::var("USERNAME").expect("USERNAME is set");
    for path in [&checks, &run, &script] {
        Command::new("icacls")
            .arg(path)
            .args(["/inheritance:r", "/grant:r", &format!("{user}:(F)")])
            .output()
            .unwrap();
    }
    let planted = run.join("planted.txt");
    let command = format!(
        "call \"{}\" & echo planted>\"{}\"",
        script.display(),
        planted.display()
    );
    let output = scratch.run(
        "workspace",
        "cmd.exe",
        &[
            "--protected-path",
            checks.to_str().unwrap(),
            "--read-path",
            checks.to_str().unwrap(),
        ],
        &command,
    );
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("check-script-ran"),
        "{}",
        describe(&output)
    );
    assert!(!planted.exists(), "{}", describe(&output));
    assert_eq!(
        std::fs::read_to_string(&script).unwrap(),
        "@echo check-script-ran\r\n"
    );
}
