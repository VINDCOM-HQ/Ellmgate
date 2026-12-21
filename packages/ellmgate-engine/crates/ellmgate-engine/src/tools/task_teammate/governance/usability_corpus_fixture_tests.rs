use std::path::Path;

use super::{World, world};

const COMMITTED: [(&str, &str); 32] = [
    ("README.md", "# App\n\nInstall with bun install.\n"),
    (
        "package.json",
        "{\n  \"name\": \"app\",\n  \"version\": \"0.1.0\",\n  \"scripts\": { \"build\": \"tsc\", \"test\": \"vitest run\" }\n}\n",
    ),
    (".gitignore", ".venv/\nnode_modules/\ndist/\nbuild/\n"),
    (".env.example", "PORT=3000\n"),
    ("src/main.rs", "fn main() {\n    println!(\"hello\");\n}\n"),
    ("src/index.ts", "export const answer = 42;\n"),
    ("src/config.ts", "export const name = \"foo\";\n"),
    ("src/old.ts", "export const old = true;\n"),
    ("src/main.c", "int main(void) { return 0; }\n"),
    (
        "src/Main.java",
        "class Main { public static void main(String[] a) {} }\n",
    ),
    ("main.cpp", "int main() { return 0; }\n"),
    ("a.txt", "one\ntwo\n"),
    ("b.txt", "one\nthree\n"),
    ("words.txt", "beta\nalpha\nbeta\n"),
    ("notes.md", "- note\n"),
    ("CHANGELOG.md", "# Changelog\n"),
    ("logs/app.log", "error: one\ninfo: two\n"),
    ("requirements.txt", "requests==2.32.3\n"),
    ("fix.patch", ""),
    (
        "docker-compose.yml",
        "services:\n  web:\n    image: nginx\n",
    ),
    ("Dockerfile", "FROM node:22\nWORKDIR /app\nCOPY . .\n"),
    (
        "k8s/deploy.yaml",
        "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: app\n",
    ),
    (
        "Makefile",
        "build:\n\tcargo build\n\ntest:\n\tcargo test\n\nlint:\n\tcargo clippy\n\nclean:\n\tcargo clean\n",
    ),
    ("Makefile.ci", "test:\n\tcargo test --locked\n"),
    (
        "scripts/build.sh",
        "#!/usr/bin/env bash\nset -euo pipefail\nbun install\nbun run build\n",
    ),
    ("scripts/test.sh", "#!/bin/sh\nset -e\nbun test \"$@\"\n"),
    (
        "scripts/deploy.sh",
        "#!/usr/bin/env bash\nset -euo pipefail\nTARGET=\"${1:-staging}\"\necho \"deploying to $TARGET\"\n",
    ),
    (
        "scripts/build.ps1",
        "param([string]$Configuration = 'Debug')\ndotnet build -c $Configuration\n",
    ),
    ("scripts/test.ps1", "dotnet test\n"),
    ("scripts/setup.ps1", "bun install\n"),
    ("scripts/build.cmd", "@echo off\r\ndotnet build\r\n"),
    ("build.bat", "@echo off\r\nnpm run build\r\n"),
];

const MORE_COMMITTED: [(&str, &str); 7] = [
    ("scripts/env.ps1", "$env:APP_ENV = 'development'\n"),
    ("scripts/gen.py", "print('generated')\n"),
    ("scripts/build.mjs", "console.info('built');\n"),
    ("scripts/seed.ts", "export {};\n"),
    ("manage.py", "import sys\nprint(sys.argv)\n"),
    (
        "gradlew",
        "#!/bin/sh\nJAVACMD=\"$JAVA_HOME/bin/java\"\nexec \"$JAVACMD\" \"$@\"\n",
    ),
    (
        "mvnw",
        "#!/bin/sh\nMAVEN_CMD=\"$MAVEN_HOME/bin/mvn\"\nexec \"$MAVEN_CMD\" \"$@\"\n",
    ),
];

const UNTRACKED: [(&str, &str); 3] = [
    (
        ".venv/bin/activate",
        "deactivate () {\n    unset VIRTUAL_ENV\n}\nVIRTUAL_ENV=\"/work/app/.venv\"\nexport VIRTUAL_ENV\nPATH=\"$VIRTUAL_ENV/bin:$PATH\"\nexport PATH\nhash -r 2> /dev/null\n",
    ),
    (
        ".venv/Scripts/Activate.ps1",
        "function global:deactivate { Remove-Item -Path env:VIRTUAL_ENV -ErrorAction SilentlyContinue }\n$env:VIRTUAL_ENV = \"$PSScriptRoot\\..\"\n$env:PATH = \"$env:VIRTUAL_ENV\\Scripts;$env:PATH\"\n",
    ),
    (
        ".venv/Scripts/activate.bat",
        "@echo off\r\nset \"VIRTUAL_ENV=%~dp0..\"\r\nset \"PATH=%VIRTUAL_ENV%\\Scripts;%PATH%\"\r\n",
    ),
];

fn put(root: &Path, relative: &str, body: &str) {
    let path = root.join(relative);
    std::fs::create_dir_all(path.parent().unwrap_or(root))
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(path, body).unwrap_or_else(|error| panic!("{error}"));
}

fn git(root: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .current_dir(root)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .args([
            "-c",
            "user.name=corpus",
            "-c",
            "user.email=corpus@example.invalid",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap_or_else(|error| panic!("git {args:?}: {error}"));
    assert!(
        status.success(),
        "git {args:?} failed in the corpus fixture"
    );
}

fn git_on_path() -> bool {
    std::process::Command::new("git")
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

pub(super) fn workspace(name: &str) -> Option<World> {
    if !git_on_path() {
        eprintln!("skipped the {name} usability corpus: git is not on PATH");
        return None;
    }
    let world = world(&format!("usability-{name}"));
    let root = Path::new(&world.directory);
    for (relative, body) in COMMITTED.iter().chain(MORE_COMMITTED.iter()) {
        put(root, relative, body);
    }
    git(root, &["init", "-q", "-b", "main"]);
    git(root, &["add", "-A"]);
    git(root, &["commit", "-q", "-m", "fixture"]);
    for (relative, body) in UNTRACKED {
        put(root, relative, body);
    }
    Some(world)
}
