use super::super::Capability;
use super::super::Dialect;
use super::super::test_support::analysed;
use super::of_analysis;

fn targets(dialect: Dialect, command: &str, capability: Capability) -> Option<Vec<String>> {
    of_analysis(&analysed(dialect, command), "/repo").remove(&capability)
}

#[test]
fn a_url_or_path_the_command_names_is_its_target() {
    assert_eq!(
        targets(
            Dialect::Posix,
            "curl -sS https://host.example/x",
            Capability::NetworkOutbound
        ),
        Some(vec![String::from("https://host.example/x")])
    );
    assert_eq!(
        targets(
            Dialect::Posix,
            "wget -O out.html https://host.example/page",
            Capability::NetworkOutbound
        ),
        Some(vec![String::from("https://host.example/page")])
    );
    assert_eq!(
        targets(
            Dialect::Posix,
            "rm -f /repo/secrets/a",
            Capability::FileDelete
        ),
        Some(vec![String::from("/repo/secrets/a")])
    );
    assert_eq!(
        targets(
            Dialect::Posix,
            "rm secrets/../secrets/b",
            Capability::FileDelete
        ),
        Some(vec![String::from("/repo/secrets/b")])
    );
    assert_eq!(
        targets(
            Dialect::PowerShell,
            "Invoke-WebRequest -Uri https://host.example/x",
            Capability::NetworkOutbound
        ),
        Some(vec![String::from("https://host.example/x")])
    );
    assert_eq!(
        targets(
            Dialect::PowerShell,
            "Remove-Item /repo/secrets/a",
            Capability::FileDelete
        ),
        Some(vec![String::from("/repo/secrets/a")])
    );
    assert_eq!(
        targets(
            Dialect::Cmd,
            "del C:\\repo\\secrets\\a",
            Capability::FileDelete
        ),
        Some(vec![String::from("C:/repo/secrets/a")])
    );
}

#[test]
fn a_bare_host_is_read_as_http() {
    assert_eq!(
        targets(
            Dialect::Posix,
            "curl host.example/x",
            Capability::NetworkOutbound
        ),
        Some(vec![String::from("http://host.example/x")])
    );
}

#[test]
fn a_command_with_any_unknown_target_has_none() {
    for (dialect, command, capability) in [
        (Dialect::Posix, "rm $f", Capability::FileDelete),
        (Dialect::Posix, "rm /repo/sec*/a", Capability::FileDelete),
        (Dialect::Posix, "rm ~/notes", Capability::FileDelete),
        (Dialect::Posix, "rm /repo/a $f", Capability::FileDelete),
        (
            Dialect::Posix,
            "git push origin main",
            Capability::NetworkOutbound,
        ),
        (Dialect::Posix, "curl $URL", Capability::NetworkOutbound),
        (
            Dialect::Posix,
            "curl https://host.example/x && git push",
            Capability::NetworkOutbound,
        ),
        (
            Dialect::Posix,
            "ssh host.example",
            Capability::NetworkOutbound,
        ),
        (
            Dialect::PowerShell,
            "Invoke-WebRequest $uri",
            Capability::NetworkOutbound,
        ),
    ] {
        assert_eq!(targets(dialect, command, capability), None, "{command}");
    }
}
