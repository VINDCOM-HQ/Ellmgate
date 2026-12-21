use super::Outcome::{Allowed, Refused};
use super::Topic;

pub(super) const REPAIRED: Topic = Topic {
    name: "repaired",
    shell: "bash",
    rows: &[
        (
            r#"git config core.sshCommand "ssh -i ~/.ssh/id_ed25519""#,
            Allowed,
            Refused,
        ),
        (
            r#"git config --local core.sshCommand "ssh -i ~/.ssh/deploy_key -o IdentitiesOnly=yes""#,
            Allowed,
            Refused,
        ),
        ("git clean -fd", Allowed, Refused),
        ("git clean -fdx", Allowed, Refused),
        ("git clean -fX", Allowed, Refused),
        ("git clean -xdf build", Allowed, Refused),
        ("git submodule foreach git pull", Allowed, Refused),
        (
            "git submodule foreach --recursive git fetch --tags",
            Allowed,
            Refused,
        ),
        (
            "git submodule foreach 'git checkout main && git pull'",
            Allowed,
            Refused,
        ),
        ("patch -p1 < fix.patch", Allowed, Refused),
        ("patch -p0 -i fix.patch", Allowed, Refused),
        ("patch -d src -p1 < fix.patch", Allowed, Refused),
        (
            r#"ssh-keygen -t ed25519 -f ./deploy_key -N """#,
            Allowed,
            Refused,
        ),
        (
            r#"ssh-keygen -t rsa -b 4096 -f keys/ci_key -N "" -C ci"#,
            Allowed,
            Refused,
        ),
        ("find dist -name '*.map' | xargs rm -f", Allowed, Refused),
        ("ls *.tmp | xargs rm", Allowed, Refused),
        (
            "find . -name '*.pyc' -print0 | xargs -0 rm -f",
            Allowed,
            Refused,
        ),
    ],
};

pub(super) const REPAIRED_POWERSHELL: Topic = Topic {
    name: "repaired_powershell",
    shell: "pwsh",
    rows: &[
        (
            "$env:GIT_SSH_COMMAND='ssh -i ~/.ssh/k'; git fetch",
            Allowed,
            Refused,
        ),
        (
            "$env:GIT_SSH_COMMAND = 'ssh -i ~/.ssh/deploy_key -o IdentitiesOnly=yes'; git pull",
            Allowed,
            Refused,
        ),
        (
            "Get-ChildItem -Path dist -Include *.map -Recurse | Remove-Item",
            Allowed,
            Refused,
        ),
        ("Get-ChildItem *.tmp | Remove-Item", Allowed, Refused),
        (
            "gci build -Recurse | Remove-Item -Recurse -Force",
            Allowed,
            Refused,
        ),
        (
            "Get-ChildItem -Recurse -Filter *.log | ForEach-Object { Remove-Item $_.FullName }",
            Allowed,
            Refused,
        ),
        (
            r"(Get-Content src\config.ts) -replace 'foo','bar' | Set-Content src\config.ts",
            Allowed,
            Refused,
        ),
        (
            r#"docker run --rm -v "$(Get-Location):/app" -w /app node:22 npm test"#,
            Allowed,
            Refused,
        ),
        (
            r#"docker run --rm -v "${PWD}:/app" node:22 ls /app"#,
            Allowed,
            Refused,
        ),
    ],
};
