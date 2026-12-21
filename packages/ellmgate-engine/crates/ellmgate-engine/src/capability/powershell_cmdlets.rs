use super::super::Capability::{self, *};
use super::super::analysis::{Analysis, Dialect, Scope};
use super::super::classes::ExecClass;
use super::super::native::{self, Call};
use super::super::words::{Stdin, Word, basename, opens_by_association, split_plain};

const VALUED_NAMES_SHADOWING_SWITCHES: &[&str] = &["verb"];

const SWITCHES: &[&str] = &[
    "recurse",
    "force",
    "confirm",
    "whatif",
    "passthru",
    "nonewline",
    "append",
    "noclobber",
    "raw",
    "verbose",
    "debug",
    "asjob",
    "usebasicparsing",
    "wait",
    "nonewwindow",
    "notypeinformation",
    "allowclobber",
    "skippublishercheck",
    "acceptlicense",
    "hidden",
    "readonly",
    "useshellexecute",
    "loaduserprofile",
    "nonewscope",
    "inputobject",
];

struct Arguments<'a> {
    named: Vec<(String, Option<Word>)>,
    positional: Vec<&'a Word>,
}

impl Arguments<'_> {
    fn value(&self, names: &[&str]) -> Option<&Word> {
        self.named
            .iter()
            .find(|(given, _)| names.iter().any(|name| matches_name(given, name)))
            .and_then(|(_, value)| value.as_ref())
    }

    fn has(&self, names: &[&str]) -> bool {
        self.named
            .iter()
            .any(|(given, _)| names.iter().any(|name| matches_name(given, name)))
    }

    fn value_or_position(&self, names: &[&str], position: usize) -> Option<Word> {
        self.value(names)
            .cloned()
            .or_else(|| self.positional.get(position).map(|word| (*word).clone()))
    }
}

fn matches_name(given: &str, full: &str) -> bool {
    !given.is_empty() && full.starts_with(given)
}

fn is_parameter(word: &Word) -> bool {
    !word.quoted
        && word.text.len() > 1
        && word.text.starts_with('-')
        && word.text[1..].starts_with(|character: char| character.is_alphabetic())
}

fn parse(args: &[Word]) -> Arguments<'_> {
    let mut named = Vec::new();
    let mut positional = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let word = &args[index];
        if !is_parameter(word) {
            positional.push(word);
            index += 1;
            continue;
        }
        let body = word.text[1..].to_lowercase();
        if let Some((name, value)) = body.split_once(':') {
            let value = Word {
                text: word.text[word.text.len() - value.len()..].to_string(),
                dynamic: word.dynamic,
                quoted: false,
                split: word.split,
            };
            named.push((name.to_string(), Some(value)));
            index += 1;
            continue;
        }
        let switch = !VALUED_NAMES_SHADOWING_SWITCHES.contains(&body.as_str())
            && SWITCHES
                .iter()
                .any(|candidate| matches_name(&body, candidate));
        let value = (!switch)
            .then(|| args.get(index + 1))
            .flatten()
            .filter(|next| !is_parameter(next))
            .cloned();
        index += if value.is_some() { 2 } else { 1 };
        named.push((body, value));
    }
    Arguments { named, positional }
}

fn alias(name: &str) -> Option<&'static str> {
    Some(match name {
        "rm" | "del" | "erase" | "ri" | "rd" | "rmdir" => "remove-item",
        "gc" | "type" | "cat" => "get-content",
        "sc" => "set-content",
        "ac" => "add-content",
        "clc" => "clear-content",
        "ni" | "md" | "mkdir" => "new-item",
        "mi" | "mv" | "move" => "move-item",
        "ren" | "rni" => "rename-item",
        "ci" | "cp" | "copy" | "cpi" => "copy-item",
        "si" => "set-item",
        "sp" => "set-itemproperty",
        "rp" => "remove-itemproperty",
        "tee" => "tee-object",
        "epcsv" => "export-csv",
        "iwr" | "curl" | "wget" => "invoke-webrequest",
        "irm" => "invoke-restmethod",
        "iex" => "invoke-expression",
        "icm" => "invoke-command",
        "saps" | "start" => "start-process",
        "kill" | "spps" => "stop-process",
        "sasv" => "start-service",
        "spsv" => "stop-service",
        "ipmo" => "import-module",
        "%" | "foreach" => "foreach-object",
        "?" | "where" => "where-object",
        "sal" => "set-alias",
        "nal" => "new-alias",
        "sajb" => "start-job",
        "ii" => "invoke-item",
        _ => return None,
    })
}

fn simple_capabilities(cmdlet: &str) -> Option<&'static [Capability]> {
    Some(match cmdlet {
        "send-mailmessage"
        | "test-netconnection"
        | "test-connection"
        | "resolve-dnsname"
        | "new-webserviceproxy"
        | "enter-pssession"
        | "new-pssession"
        | "connect-wsman" => &[NetworkOutbound],
        "stop-process" | "debug-process" => &[ProcessControl],
        "install-module"
        | "install-package"
        | "install-script"
        | "install-psresource"
        | "update-module"
        | "update-psresource"
        | "install-packageprovider"
        | "add-appxpackage"
        | "add-windowspackage"
        | "add-windowscapability" => &[PackageInstall],
        "save-module" | "save-package" | "save-psresource" => {
            &[PackageInstall, NetworkOutbound, FileWrite]
        }
        "install-windowsfeature"
        | "uninstall-windowsfeature"
        | "enable-windowsoptionalfeature"
        | "disable-windowsoptionalfeature" => &[PackageInstall, SystemAdmin],
        "set-executionpolicy"
        | "start-service"
        | "stop-service"
        | "restart-service"
        | "set-service"
        | "new-service"
        | "remove-service"
        | "suspend-service"
        | "resume-service"
        | "register-scheduledtask"
        | "unregister-scheduledtask"
        | "set-scheduledtask"
        | "enable-scheduledtask"
        | "disable-scheduledtask"
        | "new-netfirewallrule"
        | "set-netfirewallrule"
        | "remove-netfirewallrule"
        | "set-netfirewallprofile"
        | "disable-netadapter"
        | "enable-netadapter"
        | "set-netipaddress"
        | "new-netipaddress"
        | "set-dnsclientserveraddress"
        | "new-localuser"
        | "set-localuser"
        | "remove-localuser"
        | "add-localgroupmember"
        | "remove-localgroupmember"
        | "restart-computer"
        | "stop-computer"
        | "rename-computer"
        | "add-computer"
        | "set-mppreference"
        | "add-mppreference"
        | "set-date"
        | "set-timezone"
        | "clear-eventlog"
        | "remove-eventlog"
        | "limit-eventlog"
        | "set-wmiinstance"
        | "invoke-cimmethod"
        | "set-ciminstance"
        | "remove-ciminstance"
        | "new-ciminstance"
        | "invoke-wmimethod" => &[SystemAdmin],
        "format-volume"
        | "clear-disk"
        | "initialize-disk"
        | "remove-partition"
        | "remove-physicaldisk"
        | "reset-physicaldisk" => &[DestructiveIo],
        "set-acl" | "unblock-file" => &[FilePermission],
        _ => return None,
    })
}

fn is_registry(word: &Word) -> bool {
    let lower = word.lower();
    lower.starts_with("hk") || lower.starts_with("registry::")
}

fn is_environment(word: &Word) -> bool {
    word.lower().starts_with("env:")
}

const PATH: &[&str] = &["path", "literalpath", "lp", "pspath", "filepath"];

fn is_splat(word: &Word) -> bool {
    !word.quoted
        && word.text.strip_prefix('@').is_some_and(|rest| {
            rest.starts_with(|character: char| character.is_alphanumeric() || character == '_')
        })
}

fn split_list(word: &Word) -> Vec<Word> {
    word.text
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(|part| Word {
            text: part.to_string(),
            ..word.clone()
        })
        .collect()
}

fn positional_list<'a>(positional: &[&'a Word]) -> Vec<&'a Word> {
    let mut list: Vec<&Word> = Vec::new();
    for word in positional {
        let continues = list
            .last()
            .is_none_or(|previous| previous.text.ends_with(','))
            || word.text.starts_with(',');
        if !continues {
            break;
        }
        list.push(word);
    }
    list
}

fn targets(arguments: &Arguments<'_>, names: &[&str]) -> Vec<Word> {
    let splat = arguments
        .positional
        .iter()
        .find(|word| is_splat(word))
        .map(|word| Word {
            dynamic: true,
            ..(*word).clone()
        });
    let listed: Vec<Word> = match arguments.value(names) {
        Some(word) => split_list(word),
        None => positional_list(&arguments.positional)
            .into_iter()
            .filter(|word| !is_splat(word))
            .flat_map(split_list)
            .collect(),
    };
    listed.into_iter().chain(splat).collect()
}

fn environment_target(target: &Word, analysis: &mut Analysis) {
    let name = target.lower();
    let name = name.trim_start_matches("env:").trim_start_matches('\\');
    if target.dynamic || super::super::known::loads_code(name) {
        analysis.class(ExecClass::CodeLoading);
        analysis.refuse_read_only("code-loading environment change");
    }
}

fn write_targets(arguments: &Arguments<'_>, names: &[&str], analysis: &mut Analysis) {
    let found = targets(arguments, names);
    if found.is_empty() {
        analysis.write_unknown();
    }
    for target in found {
        if is_registry(&target) {
            analysis.add(SystemAdmin);
        } else if is_environment(&target) {
            environment_target(&target, analysis);
        } else {
            analysis.write(&target);
        }
    }
}

fn second_target(arguments: &Arguments<'_>, names: &[&str], analysis: &mut Analysis) {
    match arguments.value_or_position(names, 1) {
        Some(target) => analysis.write(&target),
        None => analysis.write_unknown(),
    }
}

fn remove_item(arguments: &Arguments<'_>, analysis: &mut Analysis) {
    let recursive = arguments.has(&["recurse"]);
    let force = arguments.has(&["force"]);
    let found = targets(arguments, PATH);
    if found.is_empty() {
        analysis.add(FileDelete);
        analysis.fill_listed();
    }
    for target in found {
        if is_registry(&target) {
            analysis.add(SystemAdmin);
        }
        if !is_environment(&target) {
            analysis.delete(&target, recursive, force);
        }
    }
}

fn literal_script(word: Option<&Word>, stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    match word {
        Some(word) if word.dynamic => {
            analysis.absorb(scope.nested(&word.text, Dialect::PowerShell));
            analysis.cannot_understand();
        }
        Some(word) => analysis.absorb(scope.nested(&word.text, Dialect::PowerShell)),
        None if *stdin == Stdin::Terminal => {}
        None => analysis.cannot_understand(),
    }
}

fn start_process(arguments: &Arguments<'_>, scope: &Scope<'_>, analysis: &mut Analysis) {
    if arguments
        .value(&["verb"])
        .is_some_and(|verb| verb.lower() == "runas")
        || arguments.has(&["credential"])
    {
        analysis.add(PrivilegeEscalation);
    }
    if !arguments.has(&["wait"]) {
        analysis.class(ExecClass::Detached);
    }
    let Some(program) = arguments.value_or_position(&["filepath", "path"], 0) else {
        return;
    };
    if program.dynamic {
        analysis.cannot_understand();
        return;
    }
    if opens_by_association(&program.text) {
        analysis.cannot_understand();
        if program.lower().starts_with("http") {
            analysis.add(NetworkOutbound);
        }
        return;
    }
    let argument_list = arguments.value_or_position(&["argumentlist", "args"], 1);
    if argument_list.as_ref().is_some_and(|word| word.dynamic) {
        analysis.cannot_understand();
    }
    let mut words = vec![program];
    if let Some(list) = argument_list {
        words.extend(split_plain(&list.text.replace(',', " ")));
    }
    let stdin = Stdin::Terminal;
    native::classify(
        &Call {
            words: &words,
            stdin: &stdin,
        },
        scope,
        analysis,
    );
}

fn method_member(member: &Word, analysis: &mut Analysis) {
    match member.lower().as_str() {
        "delete" => analysis.add(FileDelete),
        "moveto" | "copyto" | "create" | "createtext" | "appendtext" | "openwrite" | "encrypt"
        | "decrypt" => analysis.write_unknown(),
        _ => {}
    }
}

fn web_request(arguments: &Arguments<'_>, analysis: &mut Analysis) {
    let url = arguments.value_or_position(&["uri", "url"], 0);
    analysis.network(url.as_ref().map(|word| word.text.as_str()));
    if let Some(target) = arguments.value(&["outfile"]) {
        analysis.write(target);
    }
}

pub(super) fn classify(words: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let snapshot = analysis.targets_snapshot();
    classify_cmdlet(words, stdin, scope, analysis);
    analysis.settle_targets(snapshot);
}

fn new_item(arguments: &Arguments<'_>, analysis: &mut Analysis) {
    write_targets(arguments, PATH, analysis);
    let kind = arguments
        .value(&["itemtype", "type"])
        .map(Word::lower)
        .unwrap_or_default();
    if matches!(kind.as_str(), "symboliclink" | "junction" | "hardlink")
        && let Some(target) = arguments.value(&["target", "value"])
    {
        analysis.locate_word(target, crate::capability::analysis::located::Reach::Link);
    }
}

fn expand_archive(arguments: &Arguments<'_>, analysis: &mut Analysis) {
    match arguments.value_or_position(&["destinationpath"], 1) {
        Some(dest) => {
            analysis.write(&dest);
            analysis.locate_word(&dest, crate::capability::analysis::located::Reach::Fill);
        }
        None => analysis.write_into_cwd(),
    }
}

fn classify_cmdlet(words: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    if first.dynamic {
        analysis.cannot_understand();
        return;
    }
    if Dialect::of_script(&first.text).is_some() {
        native::classify(&Call { words, stdin }, scope, analysis);
        return;
    }
    let lower = basename(&first.text).to_lowercase();
    let plain = !first.text.contains(['/', '\\', '.']) || lower.contains('-');
    let cmdlet = if plain {
        alias(&lower).unwrap_or(&lower)
    } else {
        lower.as_str()
    };
    let args = &words[1..];
    if crate::capability::destinations::persistence::installs(cmdlet, args) {
        analysis.installs_persistence();
    }
    let arguments = parse(args);
    if let Some(capabilities) = simple_capabilities(cmdlet) {
        analysis.add_all(capabilities);
        return;
    }
    match cmdlet {
        "remove-item" => remove_item(&arguments, analysis),
        "remove-itemproperty" => {
            analysis.add(SystemAdmin);
            analysis.write_unknown();
        }
        "set-content" | "add-content" | "clear-content" | "out-file" | "set-item"
        | "set-itemproperty" | "new-itemproperty" => write_targets(&arguments, PATH, analysis),
        "new-item" => new_item(&arguments, analysis),
        "tee-object" if !arguments.has(&["variable"]) => write_targets(&arguments, PATH, analysis),
        "copy-item" | "move-item" => {
            second_target(&arguments, &["destination"], analysis);
            crate::capability::destinations::powershell_copy(
                &targets(&arguments, PATH),
                arguments.value_or_position(&["destination"], 1).as_ref(),
                arguments.has(&["recurse"]),
                cmdlet == "move-item",
                analysis,
            );
            if arguments.has(&["tosession", "fromsession"]) {
                analysis.add(NetworkOutbound);
            }
        }
        "rename-item" => second_target(&arguments, &["newname"], analysis),
        "expand-archive" => expand_archive(&arguments, analysis),
        "compress-archive" => second_target(&arguments, &["destinationpath"], analysis),
        name if name.starts_with("export-")
            || name.starts_with("out-")
                && name != "out-null"
                && name != "out-host"
                && name != "out-string"
                && name != "out-default"
                && name != "out-gridview" =>
        {
            write_targets(&arguments, PATH, analysis)
        }
        "invoke-webrequest" | "invoke-restmethod" => web_request(&arguments, analysis),
        "start-bitstransfer" => {
            analysis.network(None);
            second_target(&arguments, &["destination"], analysis);
        }
        "invoke-expression" => {
            analysis.add(ArbitraryCode);
            let script = arguments
                .value(&["command"])
                .or_else(|| arguments.positional.first().copied());
            if let Some(code) = script {
                analysis.run_code(&code.text);
            }
            literal_script(script, stdin, scope, analysis);
        }
        "invoke-item" => {
            analysis.cannot_understand();
            analysis.refuse_read_only("file association");
        }
        "set-alias" | "new-alias" | "import-alias" => {
            analysis.class(ExecClass::CodeLoading);
            if let Some(target) = arguments.value_or_position(&["value"], 1) {
                classify(
                    std::slice::from_ref(&target),
                    &Stdin::Terminal,
                    scope,
                    analysis,
                );
            }
        }
        "invoke-command" | "start-job" | "start-threadjob" => {
            if cmdlet != "invoke-command" || arguments.has(&["asjob"]) {
                analysis.class(ExecClass::Detached);
            }
            if arguments.has(&[
                "computername",
                "session",
                "hostname",
                "vmname",
                "containerid",
                "uri",
                "connectionuri",
            ]) {
                analysis.add(NetworkOutbound);
            }
            if let Some(path) = arguments.value(&["filepath"]) {
                analysis.absorb(scope.script(&path.text, Some(Dialect::PowerShell)));
            }
        }
        "add-type" => {
            analysis.add(ArbitraryCode);
            if arguments.has(&["typedefinition", "memberdefinition", "path", "literalpath"]) {
                analysis.cannot_understand();
            }
        }
        "import-module" => {
            if let Some(path) = arguments.value_or_position(&["name"], 0)
                && Dialect::of_script(&path.text).is_some()
            {
                analysis.absorb(scope.script(&path.text, Some(Dialect::PowerShell)));
            }
        }
        "start-process" => start_process(&arguments, scope, analysis),
        "foreach-object" => {
            if let Some(member) = arguments
                .value(&["membername"])
                .or_else(|| arguments.positional.first().copied())
                && !member.text.starts_with('{')
            {
                method_member(member, analysis);
            }
        }
        "new-object" => {
            if arguments.has(&["comobject"]) {
                analysis.add(ArbitraryCode);
            }
        }
        name if super::super::known::is_benign_cmdlet(name) => {}
        _ => native::classify(&Call { words, stdin }, scope, analysis),
    }
}
