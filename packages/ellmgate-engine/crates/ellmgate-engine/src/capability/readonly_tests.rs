use super::Dialect;
use super::classes::RepositoryCode;
use super::test_support::{Fake, analysed, analysed_with, read_only};

fn admitted(dialect: Dialect, command: &str) {
    let analysis = analysed(dialect, command);
    assert!(
        analysis.read_only_admitted(),
        "{command} should be read-only, refused for {:?} {:?} {:?}",
        analysis.read_only_refusals,
        analysis.capabilities,
        analysis.classes
    );
}

fn refused(dialect: Dialect, command: &str) {
    assert!(
        !read_only(dialect, command),
        "{command} must not be read-only"
    );
}

#[test]
fn compound_read_commands_are_admitted() {
    for command in [
        "ls -la src && cat README.md | head -n 20",
        "grep -rn TODO src | sort | uniq -c",
        "find . -name '*.rs' -type f | wc -l",
        "git status --short; git log --oneline -n 5",
        "git diff --stat 2>/dev/null",
        "ls > /dev/null 2>&1",
        "cat <<EOF\nhello\nEOF\n",
        "echo \"$(git rev-parse HEAD)\"",
        "jq .name package.json",
        "sed -n 1,10p README.md",
        "command -v git",
        "for f in *.md; do wc -l \"$f\"; done",
        "[ -f README.md ] && cat README.md",
        "cd src && git status",
    ] {
        admitted(Dialect::Posix, command);
    }
    for command in [
        "Get-ChildItem -Recurse src | Where-Object { $_.Length -gt 1000 } | Select-Object Name",
        "Get-Content README.md | Measure-Object -Line",
        "Get-ChildItem | ForEach-Object { $_.Name.ToUpper() }",
        "git log --oneline",
        "Get-ChildItem > $null",
        "$files = Get-ChildItem src",
    ] {
        admitted(Dialect::PowerShell, command);
    }
    for command in [
        "dir /b src",
        "type README.md | findstr TODO",
        "echo done",
        "set PATH",
        "dir > nul",
    ] {
        admitted(Dialect::Cmd, command);
    }
}

#[test]
fn every_write_route_and_runner_is_refused() {
    for command in [
        "echo x > notes.txt",
        "cat a >> b",
        "ls &",
        "nohup ls",
        "f() { ls; }; f",
        "alias l=ls",
        "GIT_PAGER=./pager git log",
        "PATH=. ls",
        "awk '{system(\"id\")}' f",
        "less -o out.txt README.md",
        "python -c 1",
        "python3 x.py",
        "node x.js",
        "bash -c 'ls'",
        "sh run.sh",
        "./run.sh",
        "./ls",
        "/bin/ls",
        "npm test",
        "make",
        "cargo build",
        "docker run --rm alpine ls",
        "frobnicate",
        "$CMD x",
        "eval ls",
        "source x.sh",
        "xargs rm",
        "find . -delete",
        "find . -exec cat {} \\;",
        "find . -fprint out",
        "sed -i s/a/b/ f",
        "sed -n 'w out' f",
        "sed 's/a/b/e' f",
        "sed -f script.sed f",
        "sort -o out in",
        "sort -uo out in",
        "sort --compress-program=gzip in",
        "uniq a b",
        "rg --pre ./x.sh TODO",
        "rg --pre-glob '*.gz' TODO",
        "env FOO=1 ls",
        "env -S 'ls'",
        "date -s 2020-01-01",
        "date 0101",
        "hostname evil",
        "tree -o out.txt",
        "find . $FLAG",
        "sed $SCRIPT f",
        "command git status",
        "git -c core.pager=cat log",
        "git -cfoo=bar log",
        "git --config-env=core.pager=X log",
        "git --exec-path=/tmp log",
        "git --git-dir=/tmp/x log",
        "git commit -m x",
        "git push",
        "git branch feature",
        "git branch -D old",
        "git tag v1",
        "git stash",
        "git stash drop",
        "git remote add origin x",
        "git config user.name x",
        "git log --output=x.txt",
        "git grep -O TODO",
        "git $SUB",
        "echo $(rm x)",
        "cat <(rm x)",
        "curl https://example.com",
    ] {
        refused(Dialect::Posix, command);
    }
}

#[test]
fn powershell_and_cmd_routes_are_refused() {
    for command in [
        "Set-Content x.txt hi",
        "Get-Content a | Out-File b",
        "Remove-Item x",
        "Get-ChildItem | ForEach-Object { Remove-Item $_ }",
        "Get-ChildItem | ForEach-Object Delete",
        "[System.IO.File]::ReadAllText('x')",
        "'abc'.Invoke()",
        "(Get-Item x).Delete()",
        "& $cmd",
        "& 'C:\\tools\\x.exe'",
        ". .\\profile.ps1",
        "Invoke-Expression 'ls'",
        "function f { ls }",
        "$env:PATH = 'C:\\x'",
        "Start-Process notepad",
        "Start-Job { ls }",
        "Get-Process &",
        "Get-ChildItem > out.txt",
        "python x.py",
        "cmd /c dir",
        "Invoke-WebRequest https://example.com",
        "git -c alias.x=!rm x",
    ] {
        refused(Dialect::PowerShell, command);
    }
    for command in [
        "echo x > notes.txt",
        "del notes.txt",
        "copy a b",
        "set PATH=C:\\x",
        "set /a X=1",
        "start notepad",
        "powershell -Command Get-ChildItem",
        "python x.py",
        "if exist x type x",
        "call x.bat",
        "x.bat",
    ] {
        refused(Dialect::Cmd, command);
    }
}

#[test]
fn repository_config_that_runs_code_refuses_every_git_use() {
    let fake = Fake {
        repository: RepositoryCode::Config,
        ..Fake::default()
    };
    for command in ["git status", "git log", "git diff"] {
        assert!(
            !analysed_with(Dialect::Posix, command, &fake).read_only_admitted(),
            "{command}"
        );
    }
}

struct ExtensionLookup;

impl crate::tool_seam::ExtensionToolHooks for ExtensionLookup {
    fn run_tool(
        &self,
        _name: &str,
        _args: &serde_json::Value,
        _ctx: &crate::tools::ToolContext,
    ) -> Option<anyhow::Result<crate::tools::ToolResult>> {
        None
    }

    fn read_only_tools(&self) -> &'static [&'static str] {
        &["extension_lookup"]
    }
}

fn tool_admitted(hooks: &dyn crate::tool_seam::ExtensionToolHooks, name: &str) -> bool {
    super::readonly::tool_allowed_with(hooks, name, true)
}

#[test]
fn read_only_admits_an_extension_tool_only_when_its_extension_declares_it_read_only() {
    let community = crate::tool_seam::CommunityToolHooks;
    assert!(!tool_admitted(&community, "extension_lookup"));
    assert!(tool_admitted(&ExtensionLookup, "extension_lookup"));
    assert!(!tool_admitted(&ExtensionLookup, "write"));
    assert!(tool_admitted(&community, "read"));
}
