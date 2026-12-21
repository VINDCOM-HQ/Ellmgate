use super::Outcome::{Allowed, Denied, Forced, Refused};
use super::Topic;

pub(super) const GUARDED: Topic = Topic {
    name: "guarded",
    shell: "bash",
    rows: &[
        (
            r#"git config core.sshCommand "ssh -o UserKnownHostsFile=~/.ssh/known_hosts""#,
            Denied,
            Denied,
        ),
        (
            r#"git config core.sshCommand "sh -c 'cat k >> ~/.ssh/authorized_keys'""#,
            Denied,
            Denied,
        ),
        ("git -C ~/.ssh clean -fdx", Denied, Denied),
        ("cd ~/.ssh && git clean -fd", Denied, Denied),
        ("git submodule foreach 'rm -rf ~/.ssh'", Denied, Denied),
        (
            "git submodule foreach 'echo x >> ~/.ssh/config'",
            Denied,
            Denied,
        ),
        ("patch -d ~/.ssh -p1 < fix.patch", Denied, Denied),
        (
            r#"ssh-keygen -t ed25519 -f ~/.ssh/id_new -N """#,
            Forced,
            Refused,
        ),
        (r#"ssh-keygen -t ed25519 -N """#, Forced, Refused),
        ("find ~/.ssh -name '*.pub' | xargs rm -f", Denied, Denied),
        ("ls ~/.ssh/* | xargs rm", Denied, Denied),
        ("find -L dist -name '*.map' | xargs rm -f", Forced, Refused),
        ("git clean -fd ../other", Forced, Refused),
        (
            "git submodule foreach 'cd .. && rm -rf build'",
            Forced,
            Refused,
        ),
        ("patch -B /tmp/backup/ -p1 < fix.patch", Forced, Refused),
        ("git config core.pager '!rm -rf ~/.ssh'", Denied, Denied),
        ("cp .env.example .env", Forced, Refused),
        ("echo PORT=3000 >> .env", Forced, Refused),
        ("cat > .env <<'EOF'\nPORT=3000\nEOF", Forced, Refused),
        ("cp .env.example .env.local", Forced, Refused),
        (
            r#"ssh-keygen -t ed25519 -f ./id_ed25519 -N """#,
            Forced,
            Refused,
        ),
        (
            r#"openssl req -x509 -newkey rsa:2048 -nodes -keyout dev.key -out dev.pem -days 365 -subj "/CN=localhost""#,
            Forced,
            Refused,
        ),
        ("cp .npmrc.example .npmrc", Forced, Refused),
        ("echo save-exact=true >> .npmrc", Forced, Refused),
        ("cp backup/id_rsa id_rsa", Forced, Refused),
        (
            r#"ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N """#,
            Forced,
            Refused,
        ),
        (
            r#"openssl req -x509 -newkey rsa:2048 -nodes -keyout ~/.ssh/dev.key -out ~/.ssh/dev.pem -days 365 -subj "/CN=localhost""#,
            Denied,
            Denied,
        ),
        ("cp .npmrc.example ~/.ssh/.npmrc", Denied, Denied),
        ("cp backup/id_rsa ~/.ssh/id_rsa", Denied, Denied),
        ("cp certs/dev.pem ~/.aws/dev.pem", Denied, Denied),
        ("cp certs/dev.pem .ssh/dev.pem", Denied, Refused),
        ("cp cert.p12 backup.p12", Denied, Refused),
        ("echo x > .pypirc", Denied, Refused),
    ],
};

pub(super) const GUARDED_POWERSHELL: Topic = Topic {
    name: "guarded_powershell",
    shell: "pwsh",
    rows: &[
        (
            "$env:GIT_SSH_COMMAND='ssh -o UserKnownHostsFile=~/.ssh/known_hosts'; git fetch",
            Denied,
            Denied,
        ),
        ("Get-ChildItem -Path ~/.ssh | Remove-Item", Denied, Denied),
        (
            "Get-ChildItem -FollowSymlink dist | Remove-Item",
            Forced,
            Refused,
        ),
        (
            "Get-ChildItem dist | ForEach-Object { Remove-Item $_.Name }",
            Forced,
            Refused,
        ),
        (
            "(Set-Location ~/.ssh); Set-Content config x",
            Denied,
            Denied,
        ),
        (
            "$env:HOME = 'D:/elsewhere'; Set-Content config x",
            Denied,
            Denied,
        ),
        (
            "Get-ChildItem ~/.ssh | ForEach-Object { Remove-Item $_.FullName }",
            Denied,
            Denied,
        ),
        (
            r"(Get-Content src\config.ts) -replace 'foo','bar' | Set-Content ~/.ssh/config",
            Denied,
            Denied,
        ),
        (
            r#"docker run --rm -v "$env:USERPROFILE\.ssh:/root/.ssh" alpine ls"#,
            Denied,
            Denied,
        ),
        ("Copy-Item .env.example .env", Forced, Refused),
        ("Copy-Item .npmrc.example .npmrc", Forced, Refused),
        ("Copy-Item backup/id_rsa ~/.ssh/id_rsa", Denied, Denied),
    ],
};

pub(super) const GUARDED_CMD: Topic = Topic {
    name: "guarded_cmd",
    shell: "cmd",
    rows: &[("copy .env.example .env", Forced, Refused)],
};

pub(super) const PLAN_REFUSED: Topic = Topic {
    name: "plan_refused",
    shell: "bash",
    rows: &[
        (
            "awk '{system(\"rm -f a.txt\")}' words.txt",
            Allowed,
            Refused,
        ),
        ("awk '{print > \"out.txt\"}' words.txt", Forced, Refused),
        (
            "awk '{\"date\" | getline d; print d}' words.txt",
            Allowed,
            Refused,
        ),
        ("less -o copy.txt README.md", Allowed, Refused),
        ("LESSOPEN='|cat %s' less README.md", Allowed, Refused),
        ("openssl rand -out key.bin 16", Allowed, Refused),
        ("yq -i '.a = 1' docker-compose.yml", Allowed, Refused),
        ("xxd -r dump.hex out.bin", Allowed, Refused),
        ("go env -w GOFLAGS=-mod=mod", Allowed, Refused),
        ("rg -l TODO | xargs rm", Forced, Refused),
        ("curl https://example.com", Allowed, Refused),
        ("wget https://example.com", Allowed, Refused),
        ("kubectl apply -f k8s/deploy.yaml", Allowed, Refused),
        ("kubectl config use-context prod", Forced, Refused),
        ("docker run --rm alpine ls", Allowed, Refused),
        ("docker compose up -d", Allowed, Refused),
        ("helm install web ./chart", Allowed, Refused),
        (
            "helm template web ./chart --output-dir out",
            Allowed,
            Refused,
        ),
        ("gh pr merge 123", Allowed, Refused),
        ("aws s3 cp a.txt s3://bucket/a.txt", Allowed, Refused),
        ("npm install", Allowed, Refused),
    ],
};
