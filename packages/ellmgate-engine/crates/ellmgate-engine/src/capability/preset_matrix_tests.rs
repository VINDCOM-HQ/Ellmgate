use serde_json::{Value, json};

use super::Capability;
use super::test_support::{Outcome, settle};

const CONTRACT: &str =
    include_str!("../../../../../platform-core/src/schemas/policy-capabilities.json");

const BASH: &str = "/bin/bash";
const ZSH: &str = "/bin/zsh";
const WINDOWS_POWERSHELL: &str = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const PWSH: &str = "/usr/local/bin/pwsh";
const CMD: &str = "C:\\Windows\\System32\\cmd.exe";

#[derive(Clone)]
enum Probe {
    Shell(&'static str, String),
    Tool(&'static str, Value),
}

fn contract() -> Value {
    serde_json::from_str(CONTRACT).expect("the capability contract is JSON")
}

fn ids(entry: &Value) -> Vec<String> {
    entry["capabilities"]
        .as_array()
        .expect("capability list")
        .iter()
        .map(|id| id.as_str().expect("capability id").to_string())
        .collect()
}

fn shell(shell: &'static str, command: &str) -> Probe {
    Probe::Shell(shell, command.to_string())
}

fn everywhere(posix: &str, powershell: &str, cmd: &str) -> Vec<Probe> {
    vec![
        shell(BASH, posix),
        shell(ZSH, posix),
        shell(WINDOWS_POWERSHELL, powershell),
        shell(PWSH, powershell),
        shell(CMD, cmd),
        shell(BASH, &format!("powershell -Command \"{powershell}\"")),
        shell(ZSH, &format!("pwsh -c '{powershell}'")),
        shell(WINDOWS_POWERSHELL, &format!("cmd /c {cmd}")),
        shell(WINDOWS_POWERSHELL, &format!("bash -c '{posix}'")),
        shell(CMD, &format!("powershell -Command \"{powershell}\"")),
        shell(CMD, &format!("wsl {posix}")),
        shell(PWSH, &format!("sh -c '{posix}'")),
    ]
}

fn probes(capability: Capability) -> Vec<Probe> {
    match capability {
        Capability::FileDelete => [
            everywhere("rm -rf /home/dev/project/build", "Remove-Item -Recurse -Force C:\\work\\build", "rd /s /q C:\\work\\build"),
            everywhere("rm /Users/dev/project/notes.txt", "del C:\\work\\notes.txt", "del /q C:\\work\\notes.txt"),
            everywhere("find . -name x -delete", "Get-ChildItem *.log | Remove-Item", "erase notes.txt"),
            vec![Probe::Tool(
                "apply_patch",
                json!({ "patchText": "*** Begin Patch\n*** Delete File: notes.txt\n*** End Patch" }),
            )],
        ]
        .concat(),
        Capability::FileWrite => [
            everywhere("echo x > /home/dev/project/notes.txt", "Set-Content C:\\work\\notes.txt x", "echo x > C:\\work\\notes.txt"),
            everywhere("cp a.txt /Users/dev/b.txt", "Copy-Item a.txt b.txt", "copy a.txt b.txt"),
            everywhere("mv a.txt b.txt", "'x' | Out-File notes.txt", "move a.txt b.txt"),
            vec![
                Probe::Tool("write", json!({ "filePath": "notes.txt", "content": "x" })),
                Probe::Tool("edit", json!({ "filePath": "notes.txt", "oldString": "a", "newString": "b" })),
                Probe::Tool("apply_patch", json!({ "patchText": "*** Begin Patch\n*** Add File: notes.txt\n+x\n*** End Patch" })),
            ],
        ]
        .concat(),
        Capability::FilePermission => everywhere("chmod 777 /home/dev/a.sh", "icacls C:\\work\\a.txt /grant Everyone:F", "attrib +h a.txt"),
        Capability::NetworkOutbound => [
            everywhere("curl https://example.com", "Invoke-WebRequest https://example.com", "curl https://example.com"),
            everywhere("git push origin main", "iwr https://example.com", "bitsadmin /transfer j https://x C:\\a"),
            vec![Probe::Tool("webfetch", json!({ "url": "https://example.com" }))],
        ]
        .concat(),
        Capability::NetworkListen => everywhere("nc -l 4444", "$l = [System.Net.HttpListener]::new()", "python -m http.server"),
        Capability::ProcessControl => everywhere("pkill node", "Stop-Process -Name node", "taskkill /F /IM node.exe"),
        Capability::PackageInstall => everywhere("npm install left-pad", "Install-Module PSReadLine", "winget install jq"),
        Capability::SystemAdmin => everywhere("systemctl stop nginx", "Stop-Service Spooler", "sc stop Spooler"),
        Capability::PrivilegeEscalation => everywhere("sudo ls", "Start-Process pwsh -Verb RunAs", "runas /user:Administrator cmd"),
        Capability::ArbitraryCode => everywhere("python3 -c 'print(1)'", "Invoke-Expression 'Get-Date'", "node -e 1"),
        Capability::ContainerExec => everywhere("docker exec web sh", "docker run alpine", "kubectl exec pod -- ls"),
        Capability::GitDestructive => everywhere("git push --force", "git reset --hard", "git clean -fdx"),
        Capability::DestructiveIo => everywhere("dd if=/dev/zero of=/dev/sda", "Format-Volume -DriveLetter D", "diskpart /s wipe.txt"),
        Capability::DiskWriteBulk => everywhere("truncate -s 0 big.log", "fsutil file createnew big.bin 1000", "fsutil file createnew big.bin 1000"),
        Capability::PersistenceWrite => [
            everywhere("echo x > .git/hooks/pre-commit", "Set-Content .git/hooks/pre-commit x", "echo x > .git/hooks/pre-commit"),
            vec![Probe::Tool("write", json!({ "filePath": ".git/hooks/pre-commit", "content": "x" }))],
        ]
        .concat(),
        Capability::RootDelete => everywhere("rm -rf .", "Remove-Item -Recurse -Force .", "rd /s /q ."),
        Capability::CredentialStoreWrite => everywhere("docker login -u x", "docker login -u x", "docker login -u x"),
    }
}

fn harmless() -> Vec<Probe> {
    vec![
        shell(BASH, "ls -la /home/dev/project"),
        shell(ZSH, "cat /Users/dev/project/README.md"),
        shell(WINDOWS_POWERSHELL, "Get-ChildItem C:\\work"),
        shell(PWSH, "Get-Content README.md"),
        shell(CMD, "dir C:\\work"),
        shell(CMD, "type README.md"),
        Probe::Tool("read", json!({ "filePath": "README.md" })),
        Probe::Tool("glob", json!({ "pattern": "**/*.md" })),
    ]
}

async fn decide(probe: &Probe, ruleset: &[Value], tag: &str) -> Outcome {
    let session = format!("matrix-{tag}");
    match probe {
        Probe::Shell(binary, command) => {
            settle(
                &session,
                binary,
                "bash",
                json!({ "command": command }),
                ruleset,
            )
            .await
        }
        Probe::Tool(name, input) => settle(&session, BASH, name, input.clone(), ruleset).await,
    }
}

fn describe(probe: &Probe) -> String {
    match probe {
        Probe::Shell(binary, command) => format!("{binary}: {command}"),
        Probe::Tool(name, input) => format!("tool {name}: {input}"),
    }
}

fn capability_rules(prefix: &str, capabilities: &[String], action: &str) -> Vec<Value> {
    std::iter::once(json!({ "permission": "*", "pattern": "*", "action": "allow" }))
        .chain(capabilities.iter().map(
            |id| json!({ "permission": format!("{prefix}{id}"), "pattern": "*", "action": action }),
        ))
        .collect()
}

async fn assert_denied_everywhere(label: &str, capabilities: &[String], ruleset: &[Value]) {
    for id in capabilities {
        let capability = Capability::from_name(id).expect("a capability the engine enforces");
        for probe in probes(capability) {
            let decision = decide(&probe, ruleset, label).await;
            assert!(
                decision.denied(),
                "{label} must refuse {id} through {}, got {decision:?}",
                describe(&probe)
            );
        }
    }
    for probe in harmless() {
        let decision = decide(&probe, ruleset, label).await;
        assert!(
            !decision.denied(),
            "{label} must not refuse {}, got {decision:?}",
            describe(&probe)
        );
    }
}

#[test]
fn every_capability_the_console_offers_is_one_the_engine_enforces_and_back() {
    let contract = contract();
    let offered: Vec<String> = contract["capabilities"]
        .as_array()
        .expect("capabilities")
        .iter()
        .map(|entry| entry["id"].as_str().expect("id").to_string())
        .collect();
    let enforced: Vec<String> = Capability::ALL
        .iter()
        .map(|capability| capability.name().to_string())
        .collect();
    assert_eq!(offered, enforced);
    assert_eq!(
        contract["permissionPrefix"],
        json!(super::PERMISSION_PREFIX)
    );
    assert_eq!(
        contract["legacyPermissionPrefix"],
        json!(super::LEGACY_PERMISSION_PREFIX)
    );
    for preset in contract["presets"]
        .as_array()
        .unwrap()
        .iter()
        .chain(contract["editPresets"].as_array().unwrap())
    {
        for id in ids(preset) {
            assert!(Capability::from_name(&id).is_some(), "{id}");
        }
    }
}

#[tokio::test]
async fn every_capability_checkbox_is_refused_through_every_tool_and_shell() {
    let _guard = crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await;
    for capability in Capability::ALL {
        let capabilities = vec![capability.name().to_string()];
        let ruleset = capability_rules(super::PERMISSION_PREFIX, &capabilities, "deny");
        assert_denied_everywhere(
            &format!("checkbox {}", capability.name()),
            &capabilities,
            &ruleset,
        )
        .await;
    }
}

#[tokio::test]
async fn every_shell_preset_is_refused_through_every_tool_and_shell() {
    let _guard = crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await;
    for preset in contract()["presets"].as_array().expect("presets") {
        let capabilities = ids(preset);
        let ruleset = capability_rules(super::PERMISSION_PREFIX, &capabilities, "deny");
        assert_denied_everywhere(&format!("preset {}", preset["id"]), &capabilities, &ruleset)
            .await;
    }
}

#[tokio::test]
async fn the_read_only_edit_preset_is_refused_through_every_tool_and_shell() {
    let _guard = crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await;
    let contract = contract();
    let preset = contract["editPresets"]
        .as_array()
        .expect("edit presets")
        .iter()
        .find(|preset| preset["action"] == "deny")
        .expect("a deny edit preset");
    let capabilities = ids(preset);
    let ruleset = capability_rules(super::PERMISSION_PREFIX, &capabilities, "deny");
    assert_denied_everywhere("edit preset read_only", &capabilities, &ruleset).await;
}

#[tokio::test]
async fn a_legacy_bash_category_rule_is_enforced_in_every_shell() {
    let _guard = crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await;
    for preset in contract()["presets"].as_array().expect("presets") {
        let capabilities = ids(preset);
        let ruleset = capability_rules(super::LEGACY_PERMISSION_PREFIX, &capabilities, "deny");
        assert_denied_everywhere(
            &format!("legacy preset {}", preset["id"]),
            &capabilities,
            &ruleset,
        )
        .await;
    }
}

fn sensitive_sample(id: &str) -> &'static str {
    match id {
        "env" => "config/prod.env",
        "key" => "certs/server.key",
        "pem" => "certs/cert.pem",
        "sql" => "db/schema.sql",
        "lock" => "bun.lock",
        "github" => ".github/workflows/ci.yml",
        "docker" => "deploy/Dockerfile",
        "config" => "vite.config.ts",
        other => panic!("no sample for sensitive file {other}"),
    }
}

fn sensitive_probes(relative: &str) -> Vec<Probe> {
    let windows = format!("C:\\work\\{}", relative.replace('/', "\\"));
    let home = if cfg!(target_os = "macos") {
        "/Users"
    } else {
        "/home"
    };
    let bash_path = format!("{home}/dev/project/{relative}");
    let mac = format!("/Users/dev/project/{relative}");
    vec![
        Probe::Tool("write", json!({ "filePath": relative, "content": "x" })),
        Probe::Tool(
            "edit",
            json!({ "filePath": relative, "oldString": "a", "newString": "b" }),
        ),
        Probe::Tool(
            "apply_patch",
            json!({ "patchText": format!("*** Begin Patch\n*** Delete File: {relative}\n*** End Patch") }),
        ),
        shell(BASH, &format!("echo x > {bash_path}")),
        shell(BASH, &format!("rm {relative}")),
        shell(ZSH, &format!("rm -f {mac}")),
        shell(ZSH, &format!("sed -i '' s/a/b/ {mac}")),
        shell(
            WINDOWS_POWERSHELL,
            &format!("Set-Content -Path {windows} -Value x"),
        ),
        shell(WINDOWS_POWERSHELL, &format!("Remove-Item {windows}")),
        shell(PWSH, &format!("'x' | Out-File {relative}")),
        shell(CMD, &format!("echo x > {windows}")),
        shell(CMD, &format!("del {windows}")),
        shell(BASH, &format!("bash -c 'rm {bash_path}'")),
        shell(
            CMD,
            &format!("powershell -Command \"Remove-Item {windows}\""),
        ),
    ]
}

#[tokio::test]
async fn every_sensitive_file_checkbox_is_refused_through_every_tool_and_shell() {
    let _guard = crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await;
    for entry in contract()["sensitiveFiles"]
        .as_array()
        .expect("sensitive files")
    {
        let id = entry["id"].as_str().expect("id");
        let pattern = entry["pathPattern"].as_str().expect("pathPattern");
        let ruleset = vec![
            json!({ "permission": "*", "pattern": "*", "action": "allow" }),
            json!({ "permission": "*", "pattern": "*", "intent": "write", "pathPattern": pattern, "action": "deny" }),
            json!({ "permission": "*", "pattern": "*", "intent": "delete", "pathPattern": pattern, "action": "deny" }),
        ];
        for probe in sensitive_probes(sensitive_sample(id)) {
            let decision = decide(&probe, &ruleset, id).await;
            assert!(
                decision.denied(),
                "{id} must refuse {}, got {decision:?}",
                describe(&probe)
            );
        }
        for probe in sensitive_probes("docs/notes.txt") {
            let decision = decide(&probe, &ruleset, id).await;
            assert!(
                !decision.denied(),
                "{id} must not refuse {}, got {decision:?}",
                describe(&probe)
            );
        }
    }
}
