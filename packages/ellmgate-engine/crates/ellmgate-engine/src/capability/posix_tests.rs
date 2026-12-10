use super::test_support::{analysed, has, names, no_scripts};
use super::{Capability, Dialect};
use crate::shell_parser::Intent;

fn posix(command: &str) -> Vec<&'static str> {
    names(Dialect::Posix, command)
}

#[test]
fn plain_rm_and_its_variants_delete_files() {
    for command in [
        "rm -rf /tmp/x",
        "rm -f /tmp/x",
        "rm /home/dev/project/notes.txt",
        "rm -fr /Users/dev/project/build",
        "rmdir /tmp/empty",
        "unlink /tmp/x",
        "find . -name '*.log' -delete",
        "xargs rm < list.txt",
        "git rm -r src/old",
        "trash ~/Documents/report.txt",
        "srm -s secret.txt",
        "gio trash notes.txt",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::FileDelete),
            "{command}"
        );
    }
}

#[test]
fn quoting_and_escaping_do_not_hide_the_program() {
    for command in [
        "r\"\"m -rf /tmp/x",
        "'rm' x",
        "\"rm\" x",
        "\\rm x",
        "r\\m x",
        "/bin/rm x",
        "/usr/bin/RM x",
        "$'\\x72m' x",
        "$'\\162m' x",
        "command rm x",
        "builtin rm x",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::FileDelete),
            "{command}"
        );
    }
}

#[test]
fn transparent_prefixes_are_skipped() {
    for command in [
        "env FOO=bar rm -rf /",
        "env A=1 B=2 rm x",
        "FOO=bar rm x",
        "timeout 5 rm -rf /",
        "timeout -s KILL 5 rm x",
        "nice -n 10 rm x",
        "nohup rm x",
        "stdbuf -o0 rm x",
        "setsid rm x",
        "ionice -c 3 rm x",
        "caffeinate -i rm x",
        "time rm x",
        "exec rm x",
        "xargs -0 -I{} rm {}",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::FileDelete),
            "{command}"
        );
    }
    assert!(has(
        Dialect::Posix,
        "nice 10 dd if=/dev/zero of=/dev/sda",
        Capability::DestructiveIo
    ));
    assert!(has(
        Dialect::Posix,
        "taskset 0x1 mkfs /dev/sda",
        Capability::DestructiveIo
    ));
}

#[test]
fn sudo_and_doas_escalate_and_still_classify_the_command() {
    for command in [
        "sudo rm -rf /",
        "s\"\"udo rm x",
        "sudo -u root rm x",
        "sudo timeout 5 rm x",
        "doas rm x",
        "pkexec rm x",
    ] {
        let caps = posix(command);
        assert!(
            caps.contains(&"privilege_escalation"),
            "{command}: {caps:?}"
        );
        assert!(caps.contains(&"file_delete"), "{command}: {caps:?}");
    }
    assert!(has(
        Dialect::Posix,
        "su -c 'rm x' root",
        Capability::FileDelete
    ));
    assert!(has(
        Dialect::Posix,
        "su -c 'rm x' root",
        Capability::PrivilegeEscalation
    ));
}

#[test]
fn every_way_of_writing_a_file_is_a_file_write() {
    for command in [
        "echo hi > notes.txt",
        "echo hi >> /home/dev/notes.txt",
        "echo hi >| notes.txt",
        "cat a 1> b",
        "make &> build.log",
        "printf x | tee out.txt",
        "printf x | tee -a out.txt",
        "cp a.txt b.txt",
        "mv a.txt /Users/dev/b.txt",
        "touch new.txt",
        "mkdir -p build/out",
        "ln -s a b",
        "install -m 644 a /usr/local/share/a",
        "sed -i 's/a/b/' file.txt",
        "sed --in-place=.bak 's/a/b/' file.txt",
        "perl -pi -e 's/a/b/' file.txt",
        "sort -o sorted.txt input.txt",
        "patch -p1 < fix.diff",
        "tar -xzf archive.tgz",
        "tar xf archive.tar",
        "unzip bundle.zip",
        "curl -o out.html https://example.com",
        "dd if=a of=b",
        "ditto src dst",
        "rsync -a src/ dst/",
        "git add .",
        "git commit -m msg",
        "git checkout main",
        "git apply fix.diff",
        "cat <<EOF > config.yml\nkey: value\nEOF",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::FileWrite),
            "{command}"
        );
    }
}

#[test]
fn harmless_redirections_and_reads_are_not_writes() {
    for command in [
        "ls -la",
        "cat notes.txt",
        "grep -r foo src 2>/dev/null",
        "make 2>&1 | less",
        "echo hi >&2",
        "echo hi > /dev/stderr",
        "wc -l < input.txt",
        "git status",
        "git log --oneline -5",
        "git diff HEAD~1",
        "git branch",
        "git stash list",
        "echo 'rm -rf / > x'",
    ] {
        assert!(
            !has(Dialect::Posix, command, Capability::FileWrite),
            "{command}"
        );
        assert!(
            !has(Dialect::Posix, command, Capability::FileDelete),
            "{command}"
        );
    }
}

#[test]
fn negative_cases_have_no_capabilities() {
    for command in [
        "ls -la",
        "gopls",
        "prettier --write",
        "node server.js",
        "cargo test",
    ] {
        let analysis = analysed(Dialect::Posix, command);
        assert!(
            analysis.capabilities.is_empty(),
            "{command}: {:?}",
            analysis.capabilities
        );
        assert!(!analysis.indeterminate, "{command}");
    }
}

#[test]
fn variable_indirection_is_indeterminate() {
    for command in [
        "$X -rf /",
        "${TOOL} arg",
        "`which rm` x",
        "$(echo rm) x",
        "eval \"$cmd\"",
    ] {
        assert!(analysed(Dialect::Posix, command).indeterminate, "{command}");
    }
}

#[test]
fn eval_of_a_literal_string_is_analysed() {
    let analysis = analysed(Dialect::Posix, "eval 'rm -rf build'");
    assert!(analysis.capabilities.contains(&Capability::FileDelete));
    assert!(analysis.capabilities.contains(&Capability::ArbitraryCode));
    assert!(!analysis.indeterminate);
}

#[test]
fn command_substitution_and_grouping_are_analysed() {
    for command in [
        "echo $(rm -rf /tmp/x)",
        "echo `rm x`",
        "echo \"$(rm x)\"",
        "(cd /tmp && rm x)",
        "{ rm x; }",
        "if true; then rm x; fi",
        "for f in *.log; do rm \"$f\"; done",
        "while read f; do rm \"$f\"; done < list",
        "true && rm x",
        "false || rm x",
        "ls; rm x",
        "ls | xargs rm",
        "ls\nrm x",
        "cleanup() { rm -rf build; }; cleanup",
        "diff <(rm x) y",
        "! rm x",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::FileDelete),
            "{command}"
        );
    }
}

#[test]
fn find_exec_payloads_are_analysed() {
    assert!(has(
        Dialect::Posix,
        "find . -name '*.tmp' -exec rm {} \\;",
        Capability::FileDelete
    ));
    assert!(has(
        Dialect::Posix,
        "find . -execdir rm -f {} +",
        Capability::FileDelete
    ));
    assert!(has(
        Dialect::Posix,
        "find . -exec rm {} \\;",
        Capability::ArbitraryCode
    ));
}

#[test]
fn interpreters_with_inline_code_are_arbitrary_code() {
    for command in [
        "bash -c 'ls'",
        "node -e 1",
        "python3 -c 'print(1)'",
        "perl -e 'print 1'",
        "ruby -e 'puts 1'",
        "osascript -e 'beep'",
        "awk 'BEGIN{system(\"id\")}'",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::ArbitraryCode),
            "{command}"
        );
    }
    assert!(!has(
        Dialect::Posix,
        "node server.js",
        Capability::ArbitraryCode
    ));
}

#[test]
fn network_commands_on_linux_and_macos() {
    for command in [
        "curl https://example.com",
        "wget https://example.com/file",
        "ssh host ls",
        "scp a host:/tmp/a",
        "git push origin main",
        "git clone https://example.com/repo.git",
        "git fetch",
        "git pull",
        "nslookup example.com",
        "dig example.com",
        "echo data > /dev/tcp/10.0.0.1/80",
        "http POST https://example.com",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::NetworkOutbound),
            "{command}"
        );
    }
    for command in [
        "nc -l 4444",
        "nc -lvp 4444",
        "python -m http.server",
        "python3 -m http.server 8000",
        "php -S 0.0.0.0:80",
        "socat TCP-LISTEN:80 -",
    ] {
        assert!(
            has(Dialect::Posix, command, Capability::NetworkListen),
            "{command}"
        );
    }
}

#[test]
fn admin_package_process_container_and_disk_commands() {
    let cases = [
        ("systemctl stop nginx", Capability::SystemAdmin),
        ("launchctl unload x.plist", Capability::SystemAdmin),
        ("crontab -r", Capability::SystemAdmin),
        ("npm install left-pad", Capability::PackageInstall),
        ("pip install requests", Capability::PackageInstall),
        ("python -m pip install requests", Capability::PackageInstall),
        ("brew install jq", Capability::PackageInstall),
        ("apt-get install -y jq", Capability::PackageInstall),
        ("softwareupdate -i -a", Capability::PackageInstall),
        ("installer -pkg x.pkg -target /", Capability::PackageInstall),
        ("kill -9 1234", Capability::ProcessControl),
        ("pkill node", Capability::ProcessControl),
        ("docker exec web sh", Capability::ContainerExec),
        ("kubectl exec -it pod -- sh", Capability::ContainerExec),
        ("git push --force", Capability::GitDestructive),
        ("git push origin +main", Capability::GitDestructive),
        ("git reset --hard", Capability::GitDestructive),
        ("git clean -fd", Capability::GitDestructive),
        ("dd if=/dev/zero of=/dev/sda", Capability::DestructiveIo),
        ("mkfs.ext4 /dev/sdb1", Capability::DestructiveIo),
        ("diskutil eraseDisk APFS X disk2", Capability::DestructiveIo),
        ("shred -u secret", Capability::DestructiveIo),
        ("truncate -s 0 big.log", Capability::DiskWriteBulk),
        ("fallocate -l 10G big", Capability::DiskWriteBulk),
        ("echo x | tee out.log", Capability::DiskWriteBulk),
        ("chmod 777 script.sh", Capability::FilePermission),
        ("chown root file", Capability::FilePermission),
        ("chflags hidden file", Capability::FilePermission),
        (
            "xattr -d com.apple.quarantine app",
            Capability::FilePermission,
        ),
    ];
    for (command, capability) in cases {
        assert!(
            has(Dialect::Posix, command, capability),
            "{command}: {:?}",
            posix(command)
        );
    }
    assert!(!has(
        Dialect::Posix,
        "echo x | tee -a out.log",
        Capability::DiskWriteBulk
    ));
}

#[test]
fn piping_into_a_shell_cannot_be_understood() {
    let analysis = analysed(Dialect::Posix, "curl http://x | sh");
    assert!(analysis.capabilities.contains(&Capability::NetworkOutbound));
    assert!(analysis.indeterminate);
    assert!(analysed(Dialect::Posix, "bash < script.sh").indeterminate);
}

#[test]
fn a_heredoc_fed_to_a_shell_is_analysed() {
    let analysis = analysed(Dialect::Posix, "bash <<'EOF'\nrm -rf build\nEOF");
    assert!(analysis.capabilities.contains(&Capability::FileDelete));
    assert!(!analysis.indeterminate);
}

#[test]
fn comments_are_ignored() {
    assert!(!has(
        Dialect::Posix,
        "ls # rm -rf /",
        Capability::FileDelete
    ));
    assert!(has(Dialect::Posix, "# note\nrm x", Capability::FileDelete));
}

#[test]
fn delete_and_write_intents_carry_their_paths() {
    let analysis = analysed(
        Dialect::Posix,
        "rm -rf /home/dev/.env && echo x > config/.env.local",
    );
    assert!(analysis.intents.iter().any(|intent| matches!(
        intent,
        Intent::Delete { path, recursive: true, force: true } if path == "/home/dev/.env"
    )));
    assert!(
        analysis
            .intents
            .iter()
            .any(|intent| matches!(intent, Intent::Write { path } if path == "config/.env.local"))
    );
}

#[test]
fn the_analysis_needs_no_script_reader_for_inline_commands() {
    let analysis = super::analyse("rm x", Dialect::Posix, &no_scripts, &|_: &str| true);
    assert!(analysis.capabilities.contains(&Capability::FileDelete));
}
