use super::classes::ExecClass;

const BENIGN: &[&str] = &[
    "ls",
    "cat",
    "head",
    "tail",
    "wc",
    "cut",
    "tr",
    "cmp",
    "diff",
    "diff3",
    "sdiff",
    "file",
    "stat",
    "du",
    "df",
    "pwd",
    "tree",
    "date",
    "uname",
    "whoami",
    "id",
    "hostname",
    "which",
    "whereis",
    "type",
    "echo",
    "printf",
    "printenv",
    "grep",
    "egrep",
    "fgrep",
    "rg",
    "ag",
    "ack",
    "jq",
    "yq",
    "sort",
    "uniq",
    "comm",
    "join",
    "paste",
    "fold",
    "fmt",
    "nl",
    "rev",
    "tac",
    "column",
    "unexpand",
    "basename",
    "dirname",
    "realpath",
    "readlink",
    "seq",
    "yes",
    "sleep",
    "true",
    "false",
    "test",
    "[",
    "[[",
    "]]",
    "md5sum",
    "sha1sum",
    "sha224sum",
    "sha256sum",
    "sha384sum",
    "sha512sum",
    "shasum",
    "cksum",
    "b2sum",
    "sum",
    "base64",
    "base32",
    "basenc",
    "xxd",
    "od",
    "hexdump",
    "strings",
    "locale",
    "tput",
    "clear",
    "tty",
    "groups",
    "users",
    "who",
    "w",
    "uptime",
    "free",
    "vmstat",
    "iostat",
    "ps",
    "pgrep",
    "pidof",
    "lsof",
    "netstat",
    "ss",
    "nproc",
    "getconf",
    "lscpu",
    "lsblk",
    "lsusb",
    "lspci",
    "sw_vers",
    "system_profiler",
    "cd",
    "pushd",
    "popd",
    "dirs",
    "shift",
    "read",
    "wait",
    "jobs",
    "let",
    "local",
    "declare",
    "typeset",
    "readonly",
    "return",
    "exit",
    "break",
    "continue",
    "getopts",
    "umask",
    "ulimit",
    "times",
    "help",
    "shopt",
    "set",
    "unset",
    "export",
    ":",
    "findstr",
    "where",
    "ipconfig",
    "systeminfo",
    "tasklist",
    "ver",
    "fc",
    "comp",
    "clip",
    "chcp",
    "cls",
    "more",
    "less",
    "man",
    "info",
    "dir",
    "vol",
    "awk",
    "gawk",
    "mawk",
    "nawk",
    "git",
    "find",
    "sed",
    "tee",
    "tar",
    "curl",
    "wget",
    "rsync",
    "robocopy",
    "xattr",
    "icacls",
    "cacls",
    "attrib",
    "reg",
    "cipher",
    "softwareupdate",
    "nc",
    "ncat",
    "netcat",
    "socat",
    "ssh",
    "php",
    "perl",
    "ruby",
];

const SUBCOMMAND_PROGRAMS: &[&str] = &[
    "npm",
    "pnpm",
    "yarn",
    "bun",
    "pip",
    "pip3",
    "pipx",
    "uv",
    "docker",
    "podman",
    "nerdctl",
    "conda",
    "mamba",
    "micromamba",
    "poetry",
    "pdm",
    "brew",
    "nix",
    "nix-env",
    "zypper",
    "apk",
    "pkg",
    "port",
    "cargo",
    "gem",
    "deno",
    "go",
    "composer",
    "dotnet",
    "mix",
    "nuget",
    "winget",
    "choco",
    "scoop",
    "dpkg",
    "rpm",
    "kubectl",
    "crictl",
    "lxc",
    "incus",
    "ctr",
    "docker-compose",
    "diskutil",
    "vssadmin",
    "wbadmin",
    "fsutil",
    "certutil",
    "journalctl",
    "gio",
    "helm",
    "oc",
];

const COMPILERS: &[&str] = &[
    "gcc", "g++", "cc", "c++", "clang", "clang++", "rustc", "javac", "tsc", "kotlinc", "swiftc",
    "csc", "gfortran", "ld", "as",
];

const POSIX_BUILTINS: &[&str] = &[
    "cd", "pushd", "popd", "dirs", "echo", "printf", "pwd", "type", "command", "export", "unset",
    "set", "shift", "read", "wait", "jobs", "true", "false", "test", "[", "[[", "]]", ":", "let",
    "local", "declare", "typeset", "readonly", "return", "exit", "break", "continue", "getopts",
    "umask", "ulimit", "times", "history", "help", "hash", "enable", "builtin", "caller",
    "compgen", "complete", "shopt", "bind", "fc", "disown", "suspend", "logout", "kill", "eval",
    "exec", "source", ".", "alias", "unalias", "trap",
];

pub(super) fn is_builtin(name: &str) -> bool {
    POSIX_BUILTINS.contains(&name)
}

pub(super) fn is_compiler(name: &str) -> bool {
    COMPILERS.contains(&name)
}

pub(super) fn is_known(name: &str) -> bool {
    BENIGN.contains(&name)
        || SUBCOMMAND_PROGRAMS.contains(&name)
        || COMPILERS.contains(&name)
        || !super::programs::program_capabilities(name).is_empty()
        || runner_names().contains(&name)
}

const VERSIONED_BASES: &[&str] = &[
    "python3", "python2", "python", "pypy3", "pypy", "pip3", "pip", "ruby", "perl", "php", "lua",
    "luajit", "node", "nodejs", "tclsh", "guile", "julia", "gawk", "bash", "zsh", "ksh",
];

fn version_flags(name: &str) -> &'static [&'static str] {
    match name {
        "node" | "nodejs" => &["-v", "--version"],
        "bun" => &["-v", "--version", "--revision"],
        "deno" => &["-V", "--version"],
        "java" => &["--version", "-version"],
        "rustc" => &["-V", "--version", "-vV"],
        name if name.starts_with("python") || name == "py" => &["-V", "-VV", "--version"],
        _ => &[],
    }
}

pub(super) fn read_query(name: &str, args: &[&str]) -> bool {
    let flags = version_flags(name);
    let version = !args.is_empty() && args.iter().all(|arg| flags.contains(arg));
    let listing = match (name, args) {
        ("bun", ["pm", "ls", rest @ ..]) => rest.iter().all(|arg| *arg == "--all"),
        ("openssl", ["version", rest @ ..]) => rest.iter().all(|arg| arg.starts_with('-')),
        ("openssl", ["rand", rest @ ..]) => rest
            .iter()
            .all(|arg| matches!(*arg, "-hex" | "-base64") || arg.parse::<u64>().is_ok()),
        _ => false,
    };
    version || listing
}

pub(super) fn canonical_name(name: &str) -> String {
    let lower = name.to_lowercase();
    for base in VERSIONED_BASES {
        let Some(rest) = lower.strip_prefix(base) else {
            continue;
        };
        let rest = rest.trim_start_matches(['-', '.', '_']);
        if !rest.is_empty()
            && rest
                .chars()
                .all(|character| character.is_ascii_digit() || character == '.')
        {
            return (*base).to_string();
        }
    }
    lower
}

fn runner_names() -> &'static [&'static str] {
    &[
        "make",
        "gmake",
        "nmake",
        "mingw32-make",
        "ninja",
        "cmake",
        "meson",
        "bazel",
        "bazelisk",
        "buck",
        "buck2",
        "pants",
        "gradle",
        "gradlew",
        "mvn",
        "mvnw",
        "ant",
        "sbt",
        "lein",
        "rake",
        "just",
        "task",
        "turbo",
        "nx",
        "lerna",
        "rush",
        "tox",
        "nox",
        "pytest",
        "py.test",
        "jest",
        "vitest",
        "mocha",
        "ava",
        "karma",
        "phpunit",
        "rspec",
        "cucumber",
        "behave",
        "xcodebuild",
        "msbuild",
        "swift",
        "zig",
        "stack",
        "cabal",
        "flutter",
        "dart",
        "playwright",
        "cypress",
        "webpack",
        "vite",
        "rollup",
        "esbuild",
        "parcel",
        "next",
        "nuxt",
        "astro",
        "pipenv",
        "hatch",
        "rye",
        "bundle",
        "ctest",
        "scons",
        "waf",
        "invoke",
        "nmake",
    ]
}

fn first_operand<'a>(args: &'a [&'a str]) -> Option<&'a str> {
    args.iter().copied().find(|word| !word.starts_with('-'))
}

fn node_manager(name: &str, sub: Option<&str>) -> Option<ExecClass> {
    let sub = sub?;
    match sub {
        "install" | "i" | "ci" | "add" | "update" | "upgrade" | "up" | "exec" | "x" | "dlx"
        | "create" | "init" | "link" | "global" | "rebuild" | "remove" | "rm" | "uninstall"
        | "un" | "dedupe" | "prune" | "patch" | "pm" => Some(ExecClass::PackageManager),
        "run" | "run-script" | "test" | "t" | "tst" | "start" | "stop" | "restart" | "pack"
        | "publish" | "install-test" | "it" | "build" | "dev" | "lint" | "watch" | "serve" => {
            Some(ExecClass::ProjectRunner)
        }
        "ls" | "list" | "ll" | "la" | "view" | "info" | "show" | "outdated" | "audit" | "why"
        | "explain" | "whoami" | "config" | "help" | "root" | "prefix" | "bin" | "search"
        | "fund" | "doctor" | "version" | "-v" | "--version" | "licenses" | "store" | "cache"
        | "login" | "logout" | "adduser" | "deprecate" | "unpublish" | "owner" | "access"
        | "token" | "team" | "ping" | "query" | "sbom" => None,
        _ if name == "npm" => None,
        _ => Some(ExecClass::ProjectRunner),
    }
}

fn subcommand_runner(name: &str, args: &[&str]) -> Option<ExecClass> {
    let sub = first_operand(args);
    match name {
        "npm" | "pnpm" | "yarn" => node_manager(name, sub),
        "npx" | "bunx" | "pnpx" | "uvx" => Some(ExecClass::PackageManager),
        "pip" | "pip3" => match sub {
            Some("install" | "download" | "wheel") => Some(ExecClass::PackageManager),
            _ => None,
        },
        "pipx" => match sub {
            Some("install" | "run" | "inject" | "upgrade" | "reinstall") => {
                Some(ExecClass::PackageManager)
            }
            _ => None,
        },
        "uv" => match sub {
            Some("run") => Some(ExecClass::ProjectRunner),
            Some("pip" | "add" | "sync" | "tool" | "lock" | "venv" | "build" | "publish") => {
                Some(ExecClass::PackageManager)
            }
            _ => None,
        },
        "poetry" | "pdm" | "pipenv" | "hatch" | "rye" => match sub {
            Some("run" | "shell" | "test" | "build" | "publish") => Some(ExecClass::ProjectRunner),
            Some("install" | "add" | "update" | "lock" | "sync") => Some(ExecClass::PackageManager),
            _ if name == "poetry" || name == "pdm" => None,
            _ => Some(ExecClass::ProjectRunner),
        },
        "cargo" => match sub {
            Some(
                "build" | "b" | "check" | "c" | "test" | "t" | "run" | "r" | "bench" | "clippy"
                | "doc" | "d" | "fix" | "rustc" | "rustdoc" | "miri" | "nextest" | "llvm-cov"
                | "tarpaulin" | "watch",
            ) => Some(ExecClass::ProjectRunner),
            Some("install" | "add" | "update" | "fetch" | "vendor") => {
                Some(ExecClass::PackageManager)
            }
            _ => None,
        },
        "go" => match sub {
            Some("run" | "test" | "generate" | "build" | "vet" | "tool") => {
                Some(ExecClass::ProjectRunner)
            }
            Some("install" | "get" | "mod") => Some(ExecClass::PackageManager),
            _ => None,
        },
        "dotnet" => match sub {
            Some("build" | "test" | "run" | "publish" | "pack" | "watch" | "msbuild" | "tool") => {
                Some(ExecClass::ProjectRunner)
            }
            Some("add" | "restore") => Some(ExecClass::PackageManager),
            _ => None,
        },
        "mix" => match sub {
            Some("deps.get" | "local.hex" | "archive.install") => Some(ExecClass::PackageManager),
            Some(_) => Some(ExecClass::ProjectRunner),
            None => Some(ExecClass::ProjectRunner),
        },
        "composer" => match sub {
            Some("install" | "require" | "update" | "create-project" | "global") => {
                Some(ExecClass::PackageManager)
            }
            Some("run" | "run-script" | "test" | "exec") => Some(ExecClass::ProjectRunner),
            _ => None,
        },
        "gem" => match sub {
            Some("install" | "update") => Some(ExecClass::PackageManager),
            _ => None,
        },
        "bundle" => match sub {
            Some("install" | "update" | "add") => Some(ExecClass::PackageManager),
            _ => Some(ExecClass::ProjectRunner),
        },
        "conda" | "mamba" | "micromamba" => match sub {
            Some("install" | "create" | "update" | "env") => Some(ExecClass::PackageManager),
            Some("run") => Some(ExecClass::ProjectRunner),
            _ => None,
        },
        "brew" | "winget" | "choco" | "scoop" | "apt" | "apt-get" | "dnf" | "yum" | "pacman"
        | "zypper" | "apk" | "port" | "snap" | "flatpak" | "nuget" => match sub {
            Some(
                "install" | "reinstall" | "upgrade" | "update" | "add" | "import" | "in" | "-S",
            ) if !matches!((name, sub), ("apt" | "apt-get", Some("update"))) => {
                Some(ExecClass::PackageManager)
            }
            _ => None,
        },
        "cmake" => {
            if args.contains(&"--version") || args.contains(&"--help") {
                None
            } else {
                Some(ExecClass::ProjectRunner)
            }
        }
        _ if runner_names().contains(&name) => {
            if args.len() == 1 && matches!(args[0], "--version" | "-v" | "-V" | "--help" | "-h") {
                None
            } else {
                Some(ExecClass::ProjectRunner)
            }
        }
        _ => None,
    }
}

pub(super) fn runner_class(name: &str, args: &[&str]) -> Option<ExecClass> {
    subcommand_runner(name, args)
}

pub(super) fn git_runs_hooks(subcommand: &str) -> bool {
    matches!(
        subcommand,
        "commit"
            | "merge"
            | "rebase"
            | "checkout"
            | "switch"
            | "pull"
            | "push"
            | "am"
            | "cherry-pick"
            | "revert"
            | "gc"
            | "worktree"
            | "clone"
            | "apply"
            | "notes"
            | "maintenance"
    )
}

const CODE_LOADING_NAMES: &[&str] = &[
    "PATH",
    "IFS",
    "ENV",
    "BASH_ENV",
    "PROMPT_COMMAND",
    "PS0",
    "PS1",
    "PS2",
    "PS4",
    "SHELLOPTS",
    "BASHOPTS",
    "CDPATH",
    "ZDOTDIR",
    "PAGER",
    "MANPAGER",
    "SYSTEMD_PAGER",
    "EDITOR",
    "VISUAL",
    "BROWSER",
    "LESSOPEN",
    "LESSCLOSE",
    "LESSKEY",
    "LESS",
    "SSH_ASKPASS",
    "SUDO_ASKPASS",
    "GCONV_PATH",
    "CLASSPATH",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "PYTHONHOME",
    "PYTHONINSPECT",
    "PYTHONWARNINGS",
    "PERL5OPT",
    "PERL5LIB",
    "PERLLIB",
    "PERL5DB",
    "RUBYOPT",
    "RUBYLIB",
    "NODE_OPTIONS",
    "NODE_PATH",
    "JAVA_TOOL_OPTIONS",
    "_JAVA_OPTIONS",
    "JDK_JAVA_OPTIONS",
    "RUSTC",
    "RUSTC_WRAPPER",
    "RUSTDOCFLAGS",
    "RUSTFLAGS",
    "CC",
    "CXX",
    "LD",
    "MAKEFLAGS",
    "MAKEFILES",
    "PSMODULEPATH",
    "COMSPEC",
    "PATHEXT",
    "PROMPT",
    "TERMINFO",
    "HOME",
    "XDG_CONFIG_HOME",
    "GNUPGHOME",
    "COMPOSER_HOME",
    "POWERSHELL_TELEMETRY_OPTOUT",
    "RIPGREP_CONFIG_PATH",
    "BAT_CONFIG_PATH",
    "BAT_PAGER",
    "DELTA_PAGER",
    "FZF_DEFAULT_COMMAND",
    "GREP_OPTIONS",
    "WGETRC",
    "CURL_HOME",
    "EXINIT",
    "VIMINIT",
    "MYVIMRC",
    "INPUTRC",
    "TERMINFO_DIRS",
    "PSQLRC",
    "MYSQL_HOME",
    "SHELL",
];

const CODE_LOADING_PREFIXES: &[&str] = &[
    "LD_",
    "DYLD_",
    "GIT_",
    "NPM_CONFIG_",
    "YARN_",
    "PNPM_",
    "BUN_",
    "DENO_",
    "CARGO_",
    "PIP_",
    "UV_",
    "PYTHON",
    "PERL",
    "RUBY",
    "NODE_",
    "JAVA_",
    "BASH_FUNC_",
    "PYENV",
    "NVM_",
    "VOLTA_",
    "RUSTUP_",
    "GOFLAGS",
    "GOPATH",
    "GOROOT",
    "GOTOOLCHAIN",
    "DOTNET_",
    "MSBUILD",
];

const RUNS_PROGRAMS: &[&str] = &[
    "RIPGREP_CONFIG_PATH",
    "BAT_CONFIG_PATH",
    "BAT_PAGER",
    "DELTA_PAGER",
    "FZF_DEFAULT_COMMAND",
    "LESSOPEN",
    "LESSCLOSE",
    "PAGER",
    "GIT_PAGER",
    "GIT_EXTERNAL_DIFF",
    "GIT_SSH_COMMAND",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "BASH_ENV",
    "ENV",
    "PYTHONSTARTUP",
    "NODE_OPTIONS",
    "LD_PRELOAD",
    "PERL5OPT",
    "RUBYOPT",
    "EXINIT",
    "VIMINIT",
];

const SAFE_PAGERS: [&str; 4] = ["", "cat", "less", "more"];
const SAFE_NODE_FLAGS: [&str; 8] = [
    "--max-old-space-size",
    "--max-semi-space-size",
    "--enable-source-maps",
    "--no-warnings",
    "--no-deprecation",
    "--trace-warnings",
    "--stack-size",
    "--unhandled-rejections",
];

pub(super) fn benign_value(variable: &str, value: &str) -> bool {
    let upper = variable.to_uppercase();
    let value = value.trim_matches(|c| c == '"' || c == '\'');
    match upper.as_str() {
        "PAGER" | "GIT_PAGER" | "MANPAGER" => SAFE_PAGERS.contains(&value),
        "NODE_OPTIONS" => value.split_whitespace().all(|flag| {
            let name = flag.split('=').next().unwrap_or_default();
            SAFE_NODE_FLAGS.contains(&name)
        }),
        _ => false,
    }
}

pub(super) fn runs_programs(variable: &str) -> bool {
    let upper = variable.to_uppercase();
    RUNS_PROGRAMS.contains(&upper.as_str())
        || upper.starts_with("DYLD_")
        || (upper.starts_with("GIT_CONFIG_KEY_") || upper.starts_with("GIT_CONFIG_VALUE_"))
}

pub(super) fn loads_code(variable: &str) -> bool {
    let upper = variable.to_uppercase();
    CODE_LOADING_NAMES.contains(&upper.as_str())
        || CODE_LOADING_PREFIXES
            .iter()
            .any(|prefix| upper.starts_with(prefix))
}

const BENIGN_POWERSHELL_VERBS: &[&str] = &[
    "get",
    "test",
    "measure",
    "select",
    "format",
    "convertto",
    "convertfrom",
    "compare",
    "resolve",
    "join",
    "split",
    "group",
    "sort",
    "where",
    "foreach",
    "write",
    "read",
    "wait",
];

pub(super) fn is_benign_cmdlet(name: &str) -> bool {
    let Some((verb, noun)) = name.split_once('-') else {
        return false;
    };
    if noun.is_empty() {
        return false;
    }
    BENIGN_POWERSHELL_VERBS.contains(&verb) || name == "start-sleep" || name == "out-string"
}
