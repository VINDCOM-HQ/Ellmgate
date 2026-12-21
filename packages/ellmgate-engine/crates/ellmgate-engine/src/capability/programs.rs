use super::Capability::{self, *};

pub(super) fn program_capabilities(name: &str) -> &'static [Capability] {
    if name.starts_with("mkfs") || name.starts_with("newfs") {
        return &[DestructiveIo];
    }
    match name {
        "rm" | "rmdir" | "unlink" | "srm" | "trash" | "trash-put" | "trash-rm" => &[FileDelete],
        "shred" | "wipe" => &[FileDelete, DestructiveIo],
        "cp" | "mv" | "install" | "ln" | "link" | "touch" | "mkdir" | "mkfifo" | "ditto"
        | "patch" | "unzip" | "7z" | "7za" | "gzip" | "gunzip" | "bzip2" | "bunzip2" | "xz"
        | "unxz" | "zstd" | "unzstd" | "zip" | "split" | "csplit" | "xcopy" | "expand"
        | "replace" | "mklink" | "cpio" => &[FileWrite],
        "robocopy" => &[FileWrite],
        "rsync" => &[FileWrite],
        "chmod" | "chown" | "chgrp" | "chattr" | "chflags" | "setfacl" | "setfattr" | "chcon"
        | "restorecon" | "takeown" => &[FilePermission],
        "curl" | "wget" | "ssh" | "sftp" | "ftp" | "tftp" | "telnet" | "ping" | "ping6"
        | "traceroute" | "tracert" | "mtr" | "nmap" | "dig" | "nslookup" | "host" | "whois"
        | "aria2c" | "http" | "https" | "xh" | "lftp" | "smbclient" | "ncftp" | "gh" | "glab"
        | "az" | "aws" | "gcloud" | "gsutil" | "rclone" => &[NetworkOutbound],
        "scp" => &[NetworkOutbound, FileWrite],
        "npx" | "bunx" | "pnpx" | "uvx" => &[PackageInstall, NetworkOutbound, ArbitraryCode],
        "bitsadmin" => &[NetworkOutbound, FileWrite],
        "torsocks" | "proxychains" | "proxychains4" => &[NetworkOutbound],
        "kill" | "pkill" | "killall" | "xkill" | "taskkill" | "tskill" | "pskill" | "skill"
        | "renice" => &[ProcessControl],
        "apt" | "apt-get" | "aptitude" | "yum" | "dnf" | "microdnf" | "pacman" | "yay" | "paru"
        | "snap" | "flatpak" | "emerge" | "msiexec" | "installer" => &[PackageInstall],
        "systemctl" | "service" | "mount" | "umount" | "crontab" | "modprobe" | "insmod"
        | "rmmod" | "sysctl" | "reboot" | "shutdown" | "halt" | "poweroff" | "init" | "telinit"
        | "iptables" | "ip6tables" | "nft" | "ufw" | "firewall-cmd" | "ip" | "ifconfig"
        | "route" | "useradd" | "userdel" | "usermod" | "passwd" | "chpasswd" | "groupadd"
        | "groupdel" | "groupmod" | "visudo" | "launchctl" | "pfctl" | "networksetup"
        | "scutil" | "dscl" | "csrutil" | "nvram" | "pmset" | "kextload" | "kextunload"
        | "systemsetup" | "spctl" | "tmutil" | "sc" | "net" | "net1" | "schtasks" | "bcdedit"
        | "wmic" | "netsh" | "setx" | "auditpol" | "wevtutil" | "gpupdate" | "dism" | "sfc"
        | "secedit" | "powercfg" | "timedatectl" | "hostnamectl" | "update-rc.d" | "chkconfig"
        | "loginctl" | "assoc" | "ftype" => &[SystemAdmin],
        "su" | "chroot" | "nsenter" | "unshare" | "runas" | "capsh" | "setcap" | "newgrp"
        | "sg" | "sudoedit" | "ksu" | "run0" | "dzdo" | "pbrun" | "setpriv" => {
            &[PrivilegeEscalation]
        }
        "dd" | "wipefs" | "fdisk" | "sfdisk" | "cfdisk" | "parted" | "gdisk" | "sgdisk"
        | "mknod" | "losetup" | "cryptsetup" | "dmsetup" | "lvremove" | "pvremove" | "vgremove"
        | "blkdiscard" | "mkswap" | "diskpart" | "format" => &[DestructiveIo],
        "truncate" | "fallocate" | "mkfile" => &[DiskWriteBulk, FileWrite],
        "mshta" | "rundll32" | "regsvr32" | "wscript" | "cscript" | "eval" => &[ArbitraryCode],
        _ => &[],
    }
}

pub(super) fn subcommand_capabilities(program: &str, subcommand: &str) -> &'static [Capability] {
    match (program, subcommand) {
        (
            "npm" | "pnpm" | "yarn" | "bun",
            "install" | "i" | "ci" | "add" | "update" | "upgrade",
        ) => &[PackageInstall, NetworkOutbound],
        ("yarn" | "pnpm" | "npm", "global") => &[PackageInstall, NetworkOutbound],
        (
            "npm" | "pnpm" | "yarn" | "bun",
            "publish" | "login" | "adduser" | "unpublish" | "deprecate",
        ) => &[NetworkOutbound],
        ("pnpm" | "yarn", "dlx") | ("bun", "x") | ("npm", "exec" | "x") => {
            &[PackageInstall, NetworkOutbound, ArbitraryCode]
        }
        ("pip" | "pip3" | "pipx" | "uv", "install" | "sync" | "add") => {
            &[PackageInstall, NetworkOutbound]
        }
        ("pip" | "pip3", "download") | ("pipx" | "uv", "run") => &[NetworkOutbound],
        ("docker" | "podman" | "nerdctl", "push" | "pull" | "login") => &[NetworkOutbound],
        ("conda" | "mamba" | "micromamba", "install" | "create" | "update") => &[PackageInstall],
        ("poetry" | "pdm", "add" | "install") => &[PackageInstall],
        ("brew", "install" | "reinstall" | "upgrade" | "cask" | "tap") => &[PackageInstall],
        ("nix", "install") | ("nix-env", "-i" | "--install") => &[PackageInstall],
        ("zypper", "install" | "in") | ("apk", "add") | ("pkg", "install") => &[PackageInstall],
        ("port", "install") => &[PackageInstall],
        ("cargo" | "gem" | "deno", "install") => &[PackageInstall],
        ("go", "install" | "get") => &[PackageInstall],
        ("composer", "require" | "install") => &[PackageInstall],
        ("dotnet", "add" | "tool") => &[PackageInstall],
        ("mix", "install") => &[PackageInstall],
        ("nuget", "install") => &[PackageInstall],
        ("winget", "install" | "upgrade" | "import") => &[PackageInstall],
        ("choco", "install" | "upgrade") => &[PackageInstall],
        ("scoop", "install" | "update") => &[PackageInstall],
        ("dpkg", "-i" | "--install")
        | ("rpm", "-i" | "-U" | "--install" | "--upgrade" | "-ivh" | "-Uvh") => &[PackageInstall],
        ("docker" | "podman" | "nerdctl", "exec" | "run") => &[ContainerExec],
        ("kubectl", "exec" | "run" | "debug" | "attach") => &[ContainerExec],
        ("crictl", "exec" | "run") | ("lxc" | "incus", "exec" | "launch") | ("ctr", "run") => {
            &[ContainerExec]
        }
        ("docker-compose", "run" | "exec") => &[ContainerExec],
        (
            "diskutil",
            "eraseDisk" | "eraseVolume" | "zeroDisk" | "secureErase" | "partitionDisk" | "reformat"
            | "randomDisk" | "erasedisk" | "erasevolume" | "zerodisk" | "secureerase"
            | "partitiondisk" | "randomdisk",
        ) => &[DestructiveIo],
        ("diskutil", _) => &[SystemAdmin],
        ("vssadmin" | "wbadmin", "delete" | "resize") => &[DestructiveIo],
        ("fsutil", "file") => &[DiskWriteBulk, FileWrite],
        ("fsutil", _) => &[SystemAdmin],
        ("certutil", "-urlcache" | "-verifyctl") => &[NetworkOutbound, FileWrite],
        ("certutil", "-decode" | "-decodehex" | "-encode") => &[FileWrite],
        ("journalctl", "--vacuum-size" | "--vacuum-time" | "--vacuum-files" | "--rotate") => {
            &[SystemAdmin]
        }
        ("gio", "trash" | "remove") => &[FileDelete],
        ("gio", "copy" | "move" | "save" | "mkdir" | "rename") => &[FileWrite],
        _ => &[],
    }
}

pub(super) fn is_code_interpreter(name: &str) -> bool {
    !inline_code_flags(name).is_empty()
}

pub(super) fn inline_code_flags(name: &str) -> &'static [&'static str] {
    match name {
        "python" | "python2" | "python3" | "py" | "pypy" | "pypy3" => &["-c"],
        "perl" => &["-e", "-E"],
        "ruby" | "lua" | "luajit" | "julia" | "r" | "rscript" | "scala" | "groovy"
        | "osascript" => &["-e", "--eval"],
        "node" | "nodejs" | "bun" | "tsx" | "ts-node" => &["-e", "--eval", "-p", "--print"],
        "deno" => &["eval"],
        "php" => &["-r"],
        "tclsh" | "guile" => &["-c"],
        _ => &[],
    }
}

const GIT_GLOBAL_VALUES: &[&str] = &[
    "-C",
    "-c",
    "--git-dir",
    "--work-tree",
    "--namespace",
    "--super-prefix",
    "--config-env",
    "--attr-source",
];

pub(super) fn git_subcommand(args: &[&str]) -> Option<usize> {
    let mut index = 0;
    while index < args.len() {
        match args[index] {
            arg if GIT_GLOBAL_VALUES.contains(&arg) => index += 2,
            arg if arg.starts_with('-') => index += 1,
            _ => return Some(index),
        }
    }
    None
}

const SAFE_GIT_SETTINGS: &[&str] = &[
    "color.",
    "advice.",
    "user.name",
    "user.email",
    "core.quotepath",
    "core.autocrlf",
    "core.safecrlf",
    "core.longpaths",
    "core.filemode",
    "core.ignorecase",
    "core.precomposeunicode",
    "init.defaultbranch",
    "column.",
    "i18n.",
    "safe.directory",
    "log.date",
    "log.decorate",
    "log.abbrevcommit",
    "pull.rebase",
    "pull.ff",
    "push.default",
    "push.autosetupremote",
    "merge.conflictstyle",
    "rebase.autostash",
    "fetch.prune",
    "status.short",
    "status.branch",
    "diff.renames",
    "diff.algorithm",
    "diff.colormoved",
    "maintenance.auto",
    "gc.auto",
    "commit.verbose",
    "branch.sort",
    "tag.sort",
];

pub(super) fn git_setting_is_risky(setting: &str) -> bool {
    let lower = setting.to_lowercase();
    let name = lower.split('=').next().unwrap_or_default();
    lower.contains(['$', '`'])
        || !SAFE_GIT_SETTINGS
            .iter()
            .any(|safe| name.starts_with(safe) && (safe.ends_with('.') || name.len() == safe.len()))
}

pub(super) fn git_runs_configured_code(args: &[&str]) -> bool {
    let end = git_subcommand(args).unwrap_or(args.len());
    args[..end].iter().enumerate().any(|(index, arg)| {
        let setting = match *arg {
            "-c" | "--config-env" => args.get(index + 1).copied(),
            _ => arg
                .strip_prefix("--config-env=")
                .or_else(|| arg.strip_prefix("-c")),
        };
        let env_named = *arg == "--config-env" || arg.starts_with("--config-env=");
        arg.starts_with("--exec-path=")
            || setting.is_some_and(|setting| {
                env_named
                    || (git_setting_is_risky(setting) && !super::code::models_git_setting(setting))
            })
    })
}

pub(super) fn git_capabilities(args: &[&str]) -> Vec<Capability> {
    let Some(position) = git_subcommand(args) else {
        return Vec::new();
    };
    let subcommand = args[position];
    let rest = &args[position + 1..];
    let mut capabilities = Vec::new();
    if git_runs_configured_code(args) {
        capabilities.push(ArbitraryCode);
    }
    if git_writes(subcommand, rest) {
        capabilities.push(FileWrite);
    }
    let submodule_status = subcommand == "submodule" && rest.first() == Some(&"status");
    if matches!(
        subcommand,
        "clone" | "fetch" | "pull" | "push" | "ls-remote" | "archive" | "submodule"
    ) && !submodule_status
        || (subcommand == "remote" && rest.first().is_some_and(|word| *word == "update"))
    {
        capabilities.push(NetworkOutbound);
    }
    if subcommand == "rm" || (subcommand == "clean" && !cluster_has(rest, 'n', "--dry-run")) {
        capabilities.push(FileDelete);
    }
    if git_destructive(subcommand, rest) {
        capabilities.push(GitDestructive);
    }
    capabilities
}

fn cluster_has(args: &[&str], short: char, long: &str) -> bool {
    args.iter().any(|arg| {
        *arg == long || (arg.starts_with('-') && !arg.starts_with("--") && arg.contains(short))
    })
}

fn git_writes(subcommand: &str, rest: &[&str]) -> bool {
    let positional = rest.iter().any(|arg| !arg.starts_with('-'));
    match subcommand {
        "status" | "log" | "diff" | "show" | "blame" | "grep" | "ls-files" | "ls-tree"
        | "rev-parse" | "describe" | "shortlog" | "cat-file" | "help" | "version"
        | "whatchanged" | "name-rev" | "merge-base" | "rev-list" | "for-each-ref" | "show-ref"
        | "ls-remote" | "count-objects" | "fsck" | "var" | "check-ignore" | "check-attr"
        | "show-branch" | "range-diff" | "annotate" | "difftool" | "verify-commit"
        | "verify-tag" => false,
        "branch" | "tag" if rest.iter().any(|arg| matches!(*arg, "-l" | "--list")) => {
            cluster_has(rest, 'd', "--delete") || cluster_has(rest, 'm', "--move")
        }
        "branch" | "tag" => {
            positional || cluster_has(rest, 'd', "--delete") || cluster_has(rest, 'm', "--move")
        }
        "remote" => {
            positional
                && !rest
                    .iter()
                    .any(|arg| matches!(*arg, "show" | "-v" | "--verbose" | "get-url"))
        }
        "stash" => !rest
            .first()
            .is_some_and(|word| matches!(*word, "list" | "show")),
        "worktree" => rest.first() != Some(&"list"),
        "submodule" => rest.first() != Some(&"status"),
        "config" => !rest.iter().any(|arg| {
            matches!(
                *arg,
                "--get" | "--get-all" | "--list" | "-l" | "--get-regexp"
            )
        }),
        "reflog" => rest
            .first()
            .is_some_and(|word| matches!(*word, "expire" | "delete")),
        _ => true,
    }
}

fn git_destructive(subcommand: &str, rest: &[&str]) -> bool {
    let has = |flags: &[&str]| rest.iter().any(|arg| flags.contains(arg));
    match subcommand {
        "push" => {
            has(&[
                "--force",
                "--force-with-lease",
                "--mirror",
                "--delete",
                "--prune",
            ]) || cluster_has(rest, 'f', "--force")
                || cluster_has(rest, 'd', "--delete")
                || rest.iter().any(|arg| {
                    (arg.starts_with('+') || arg.starts_with(':')) && arg.len() > 1
                        || arg.starts_with("--force-with-lease=")
                })
        }
        "reset" => has(&["--hard", "--merge", "--keep"]),
        "clean" => !cluster_has(rest, 'n', "--dry-run"),
        "checkout" => has(&[".", "-f", "--force"]),
        "restore" => has(&["."]),
        "switch" => has(&["--discard-changes", "-f", "--force"]),
        "branch" => has(&["-D"]) || (has(&["--delete", "-d"]) && has(&["--force", "-f"])),
        "stash" => rest
            .first()
            .is_some_and(|word| matches!(*word, "drop" | "clear")),
        "tag" => has(&["-d", "--delete"]),
        "filter-branch" | "filter-repo" => true,
        "update-ref" => has(&["-d"]),
        "reflog" => rest
            .first()
            .is_some_and(|word| matches!(*word, "expire" | "delete")),
        _ => false,
    }
}
