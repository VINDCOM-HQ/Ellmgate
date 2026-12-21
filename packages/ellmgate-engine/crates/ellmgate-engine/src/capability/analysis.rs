use std::collections::BTreeSet;

use super::classes::{ExecClass, ProgramUse, ScriptTrust};
use super::surroundings::Surroundings;
use super::words::{Redirect, Simple, Word, basename};
use super::{Capability, CapabilitySet};
use crate::shell_parser::Intent;

const MAX_DEPTH: usize = 8;
const NULL_SINKS: &[&str] = &[
    "/dev/null",
    "/dev/stdout",
    "/dev/stderr",
    "/dev/tty",
    "$null",
    "nul",
    "nul:",
    "con",
    "con:",
];
const NETWORK_SINKS: &[&str] = &["/dev/tcp/", "/dev/udp/"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Posix,
    PowerShell,
    Cmd,
}

impl Dialect {
    pub fn of_shell(shell_binary: &str) -> Dialect {
        match super::words::program_name(shell_binary).as_str() {
            "powershell" | "pwsh" => Dialect::PowerShell,
            "cmd" => Dialect::Cmd,
            _ => Dialect::Posix,
        }
    }

    pub(super) fn of_script(path: &str) -> Option<Dialect> {
        let lower = basename(path).to_lowercase();
        let extension = lower.rsplit_once('.').map(|(_, extension)| extension)?;
        match extension {
            "sh" | "bash" | "zsh" | "ksh" | "fish" | "command" => Some(Dialect::Posix),
            "ps1" | "psm1" => Some(Dialect::PowerShell),
            "bat" | "cmd" => Some(Dialect::Cmd),
            _ => None,
        }
    }
}

#[path = "located/mod.rs"]
pub(crate) mod located;
use located::script_folder;
pub(super) use script_folder::environment_setup;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Analysis {
    pub(crate) listing_feed: Vec<located::Spelled>,
    pub(crate) command_env: Vec<(String, String, bool)>,
    pub capabilities: CapabilitySet,
    pub indeterminate: bool,
    pub intents: Vec<Intent>,
    pub classes: BTreeSet<ExecClass>,
    pub read_only_refusals: Vec<String>,
    pub unchecked: Vec<ProgramUse>,
    ran_scripts: Vec<String>,
    pub(crate) unknown_write: bool,
    untargeted: CapabilitySet,
    unknown_target: CapabilitySet,
    unresolved: CapabilitySet,
    bare_hosts: Vec<String>,
    pub(crate) locations: located::Locations,
    pub(crate) blocks: located::changes::Blocks,
}

pub(crate) const TARGETED_CAPABILITIES: [Capability; 3] = [
    Capability::FileWrite,
    Capability::FileDelete,
    Capability::NetworkOutbound,
];

pub(crate) fn is_known_target(text: &str) -> bool {
    !text.is_empty()
        && !text.contains(['*', '?', '[', '{', '$', '`'])
        && text.matches('%').count() < 2
}

pub(crate) fn is_resolvable_target(text: &str) -> bool {
    !text.is_empty() && !text.contains(['$', '`', '{']) && text.matches('%').count() < 2
}

fn looks_like_host(text: &str) -> bool {
    let host = text.split('/').next().unwrap_or_default();
    let named = host.contains('.') || host == "localhost" || host.starts_with("localhost:");
    named
        && !host.starts_with(['-', '.', ':'])
        && host
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || ".-:[]_".contains(character))
}

fn with_scheme(text: &str) -> Option<(String, bool)> {
    if text.contains("://") {
        return Some((text.to_string(), false));
    }
    looks_like_host(text).then(|| (format!("http://{text}"), true))
}

pub(crate) fn is_known_url(text: &str) -> bool {
    text.contains("://") && !text.contains(['*', '{', '$', '`'])
}

fn recorded_target_capability(intent: &Intent) -> Option<Capability> {
    match intent {
        Intent::Write { path } if is_resolvable_target(path) => Some(Capability::FileWrite),
        Intent::Delete { path, .. } if is_resolvable_target(path) => Some(Capability::FileDelete),
        Intent::Network { url: Some(url), .. } if is_known_url(url) => {
            Some(Capability::NetworkOutbound)
        }
        _ => None,
    }
}

const MAX_REFUSALS: usize = 32;

impl Analysis {
    pub(super) fn opaque() -> Analysis {
        let mut analysis = Analysis::default();
        analysis.cannot_understand();
        analysis
    }

    pub(super) fn class(&mut self, class: ExecClass) {
        self.classes.insert(class);
    }

    pub(super) fn refuse_read_only(&mut self, reason: impl Into<String>) {
        if self.read_only_refusals.len() < MAX_REFUSALS {
            self.read_only_refusals.push(reason.into());
        }
    }

    pub(super) fn unchecked_program(&mut self, name: &str, path: Option<&str>, class: ExecClass) {
        self.class(class);
        self.unchecked.push(ProgramUse {
            name: name.to_string(),
            path: path.map(str::to_string),
            class,
        });
    }

    pub fn has_class(&self, class: ExecClass) -> bool {
        self.classes.contains(&class)
    }

    pub fn read_only_admitted(&self) -> bool {
        self.read_only_refusals.is_empty()
            && self
                .capabilities
                .iter()
                .all(|capability| *capability == Capability::NetworkOutbound)
            && self.classes.is_empty()
            && !self.indeterminate
    }

    pub(super) fn add(&mut self, capability: Capability) {
        self.capabilities.insert(capability);
        if TARGETED_CAPABILITIES.contains(&capability) {
            self.untargeted.insert(capability);
        }
    }

    fn add_with_target(&mut self, capability: Capability, known: bool, resolvable: bool) {
        self.capabilities.insert(capability);
        if !known {
            self.unknown_target.insert(capability);
        }
        if !known && !resolvable {
            self.unresolved.insert(capability);
        }
    }

    pub(crate) fn has_unresolved_target(&self, capability: Capability) -> bool {
        self.untargeted.contains(&capability) || self.unresolved.contains(&capability)
    }

    pub(crate) fn reached_without_scheme(&self, url: &str) -> bool {
        self.bare_hosts.iter().any(|bare| bare == url)
    }

    pub(super) fn targets_snapshot(&self) -> (usize, CapabilitySet) {
        (self.intents.len(), self.untargeted.clone())
    }

    pub(super) fn settle_targets(&mut self, snapshot: (usize, CapabilitySet)) {
        let (intents_before, untargeted_before) = snapshot;
        let targeted: CapabilitySet = self
            .intents
            .get(intents_before..)
            .unwrap_or_default()
            .iter()
            .filter_map(recorded_target_capability)
            .collect();
        let settled: CapabilitySet = self
            .untargeted
            .difference(&untargeted_before)
            .filter(|capability| targeted.contains(capability))
            .copied()
            .collect();
        self.untargeted
            .retain(|capability| !settled.contains(capability));
    }

    pub fn target_unknown(&self, capability: Capability) -> bool {
        !TARGETED_CAPABILITIES.contains(&capability)
            || self.untargeted.contains(&capability)
            || self.unknown_target.contains(&capability)
    }

    pub(super) fn add_all(&mut self, capabilities: &[Capability]) {
        capabilities
            .iter()
            .for_each(|capability| self.add(*capability));
    }

    pub(super) fn cannot_understand(&mut self) {
        self.indeterminate = true;
        self.class(ExecClass::Opaque);
    }

    pub(super) fn write(&mut self, target: &Word) {
        if script_folder::provider_path(&target.text) {
            return;
        }
        self.add_with_target(
            Capability::FileWrite,
            !target.dynamic && is_known_target(&target.text),
            !target.dynamic && is_resolvable_target(&target.text),
        );
        if target.dynamic || target.text.is_empty() {
            self.unknown_write = true;
        }
        if !target.text.is_empty() {
            self.intents.push(Intent::Write {
                path: target.text.clone(),
            });
        }
        self.locate_word(target, located::Reach::Write);
    }

    pub(super) fn write_unknown(&mut self) {
        self.target_unresolved();
        self.add_with_target(Capability::FileWrite, false, false);
        self.unknown_write = true;
    }

    pub(super) fn delete(&mut self, target: &Word, recursive: bool, force: bool) {
        if script_folder::provider_path(&target.text) {
            return;
        }
        self.add_with_target(
            Capability::FileDelete,
            !target.dynamic && is_known_target(&target.text),
            !target.dynamic && is_resolvable_target(&target.text),
        );
        self.locate_word(target, located::Reach::Remove);
        if !target.text.is_empty() {
            self.intents.push(Intent::Delete {
                path: target.text.clone(),
                recursive,
                force,
            });
        }
    }

    pub(super) fn read(&mut self, target: &Word) {
        if !target.text.is_empty() {
            self.intents.push(Intent::Read {
                path: target.text.clone(),
            });
        }
    }

    pub(super) fn network(&mut self, url: Option<&str>) {
        let Some(text) = url else {
            self.add_with_target(Capability::NetworkOutbound, false, false);
            return;
        };
        let normalised = with_scheme(text);
        let url = normalised
            .as_ref()
            .map_or_else(|| text.to_string(), |(url, _)| url.clone());
        self.add_with_target(Capability::NetworkOutbound, is_known_url(&url), false);
        if let Some((url, true)) = &normalised {
            self.bare_hosts.push(url.clone());
        }
        self.intents.push(Intent::Network {
            url: Some(url),
            method: None,
        });
    }

    pub(super) fn ran_script(&mut self, path: &str) {
        self.ran_scripts.push(basename(path).to_lowercase());
    }

    pub(super) fn absorb_process(&mut self, mut other: Analysis) {
        other.locations.moved = false;
        other.locations.hops.clear();
        self.absorb(other);
    }

    pub(super) fn absorb_for(&mut self, path: &str, other: Analysis) {
        if Dialect::of_script(path) == Some(Dialect::PowerShell) {
            self.absorb(other);
        } else {
            self.absorb_process(other);
        }
    }

    pub(super) fn absorb(&mut self, other: Analysis) {
        self.capabilities.extend(other.capabilities);
        self.indeterminate |= other.indeterminate;
        self.intents.extend(other.intents);
        self.ran_scripts.extend(other.ran_scripts);
        self.unknown_write |= other.unknown_write;
        self.untargeted.extend(other.untargeted);
        self.unknown_target.extend(other.unknown_target);
        self.unresolved.extend(other.unresolved);
        self.bare_hosts.extend(other.bare_hosts);
        self.locations.absorb(other.locations);
        self.classes.extend(other.classes);
        self.unchecked.extend(other.unchecked);
        for reason in other.read_only_refusals {
            self.refuse_read_only(reason);
        }
    }

    pub(super) fn redirect(&mut self, redirect: &Redirect) {
        if !redirect.writes {
            self.read(&redirect.target);
            return;
        }
        let lower = redirect.target.lower().replace('\\', "/");
        if NULL_SINKS.contains(&lower.as_str()) || lower.starts_with("/dev/fd/") {
            return;
        }
        self.refuse_read_only("write redirection");
        if NETWORK_SINKS.iter().any(|sink| lower.starts_with(sink)) {
            self.add(Capability::NetworkOutbound);
            return;
        }
        self.write(&redirect.target);
    }

    fn written_names(&self) -> Vec<String> {
        self.intents
            .iter()
            .filter_map(|intent| match intent {
                Intent::Write { path } => Some(basename(path).to_lowercase()),
                _ => None,
            })
            .collect()
    }

    fn runs_what_it_writes(&self) -> bool {
        if self.ran_scripts.is_empty() {
            return false;
        }
        if self.unknown_write {
            return true;
        }
        let written = self.written_names();
        self.ran_scripts
            .iter()
            .any(|script| written.contains(script))
    }
}

const MAX_COMMANDS: usize = 256;
const MAX_SCRIPT_COMMANDS: usize = 4096;

pub(super) struct Shared {
    budget: std::cell::Cell<usize>,
    script_budget: std::cell::Cell<usize>,
    pub(super) chain: std::cell::RefCell<Vec<String>>,
    pub(super) risky: std::cell::RefCell<std::collections::HashMap<String, Vec<(String, String)>>>,
    pub(super) aliases:
        std::cell::RefCell<std::collections::HashMap<String, super::git::AliasLookup>>,
}

impl Shared {
    fn new() -> Shared {
        Shared {
            budget: std::cell::Cell::new(MAX_COMMANDS),
            script_budget: std::cell::Cell::new(MAX_SCRIPT_COMMANDS),
            chain: std::cell::RefCell::new(Vec::new()),
            risky: std::cell::RefCell::new(std::collections::HashMap::new()),
            aliases: std::cell::RefCell::new(std::collections::HashMap::new()),
        }
    }
}

pub(super) struct Scope<'a> {
    pub surroundings: &'a dyn Surroundings,
    pub depth: usize,
    pub shared: &'a Shared,
    pub in_script: bool,
}

impl Scope<'_> {
    pub fn spend(&self, analysis: &mut Analysis) -> bool {
        let budget = if self.in_script {
            &self.shared.script_budget
        } else {
            &self.shared.budget
        };
        let left = budget.get();
        if left == 0 {
            if self.in_script {
                analysis.target_unresolved();
            } else {
                analysis.exhausted();
            }
            return false;
        }
        budget.set(left - 1);
        analysis.next_command();
        true
    }

    fn nested_script(&self, text: &str, dialect: Dialect) -> Analysis {
        if self.depth >= MAX_DEPTH {
            return Analysis::opaque();
        }
        let inner = Scope {
            surroundings: self.surroundings,
            depth: self.depth + 1,
            shared: self.shared,
            in_script: true,
        };
        analyse_in(text, dialect, &inner)
    }

    pub fn nested(&self, text: &str, dialect: Dialect) -> Analysis {
        if self.depth >= MAX_DEPTH {
            return Analysis::opaque();
        }
        let inner = Scope {
            surroundings: self.surroundings,
            depth: self.depth + 1,
            shared: self.shared,
            in_script: self.in_script,
        };
        analyse_in(text, dialect, &inner)
    }

    pub fn nested_words(&self, words: &[Word], dialect: Dialect) -> Analysis {
        let mut analysis = self.nested(&super::words::join_raw(words), dialect);
        if super::words::any_dynamic(words) {
            analysis.cannot_understand();
        }
        analysis
    }

    fn read_script(&self, path: &str, body: &str, dialect: Dialect) -> Analysis {
        self.read_script_as(path, body, (dialect, false))
    }

    fn read_script_as(&self, path: &str, body: &str, mode: (Dialect, bool)) -> Analysis {
        let (dialect, sourced) = mode;
        let body = script_folder::substituted(body, path, (dialect, sourced));
        let mut analysis = self.nested_script(&body, dialect);
        let trust = self.surroundings.trust(path);
        if trust == ScriptTrust::CommittedBeforeSession {
            analysis.locations.outside = false;
            analysis.indeterminate = false;
            analysis
                .classes
                .retain(|class| *class == ExecClass::Detached);
            analysis.unchecked.clear();
        }
        analysis.class(trust.class());
        analysis.refuse_read_only("script file");
        analysis
    }

    fn program_script(&self, path: &str) -> Analysis {
        let mut analysis = Analysis::default();
        analysis.class(ExecClass::Interpreter);
        analysis.class(self.surroundings.trust(path).class());
        analysis
    }

    pub fn interpreter_script(&self, path: &str) -> Analysis {
        let mut analysis = match self.surroundings.script(path) {
            Some(_) => self.program_script(path),
            None => {
                let mut missing = Analysis::default();
                missing.class(ExecClass::ScriptOther);
                missing
            }
        };
        analysis.refuse_read_only("script file");
        analysis.ran_script(path);
        analysis
    }

    pub fn script(&self, path: &str, dialect: Option<Dialect>) -> Analysis {
        let mut analysis = match self.surroundings.script(path) {
            Some(body) => match dialect
                .map(Interpreter::Shell)
                .unwrap_or_else(|| interpreter(&body))
            {
                Interpreter::Shell(dialect) => self.read_script(path, &body, dialect),
                Interpreter::Program => self.program_script(path),
            },
            None => {
                let mut missing = Analysis::opaque();
                missing.class(ExecClass::ScriptOther);
                missing
            }
        };
        analysis.refuse_read_only("script file");
        analysis.ran_script(path);
        analysis
    }

    pub fn sourced_script(&self, path: &str, dialect: Option<Dialect>) -> Analysis {
        if script_folder::environment_setup(path) {
            return Analysis::default();
        }
        let mut analysis = match self.surroundings.script(path) {
            Some(body) => {
                let dialect = dialect
                    .or_else(|| Dialect::of_script(path))
                    .unwrap_or(Dialect::Posix);
                self.read_script_as(path, &body, (dialect, true))
            }
            None => {
                let mut missing = Analysis::opaque();
                missing.class(ExecClass::ScriptOther);
                missing
            }
        };
        analysis.refuse_read_only("script file");
        analysis.ran_script(path);
        analysis
    }

    pub fn optional_script(&self, path: &str) -> Analysis {
        let mut analysis = match self
            .surroundings
            .script(path)
            .map(|body| (interpreter(&body), body))
        {
            Some((Interpreter::Shell(dialect), body)) => self.read_script(path, &body, dialect),
            Some((Interpreter::Program, _)) => self.program_script(path),
            None => {
                let mut binary = Analysis::opaque();
                binary.unchecked_program(path, Some(path), ExecClass::Relocated);
                binary
            }
        };
        analysis.refuse_read_only("path-like program");
        analysis.ran_script(path);
        analysis
    }
}

enum Interpreter {
    Shell(Dialect),
    Program,
}

const SHEBANG_SHELLS: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ash", "ksh", "mksh", "fish", "yash",
];

fn interpreter(body: &str) -> Interpreter {
    let Some(line) = body.lines().next().and_then(|line| line.strip_prefix("#!")) else {
        return Interpreter::Shell(Dialect::Posix);
    };
    let mut tokens = line
        .split_whitespace()
        .map(|token| basename(token).to_lowercase());
    let first = tokens.next().unwrap_or_default();
    let program = if first == "env" {
        tokens
            .find(|token| !token.starts_with('-'))
            .unwrap_or_default()
    } else {
        first
    };
    match program.as_str() {
        "pwsh" | "powershell" => Interpreter::Shell(Dialect::PowerShell),
        name if SHEBANG_SHELLS.contains(&name) => Interpreter::Shell(Dialect::Posix),
        _ => Interpreter::Program,
    }
}

pub(super) fn analyse_in(text: &str, dialect: Dialect, scope: &Scope<'_>) -> Analysis {
    let mut analysis = match dialect {
        Dialect::Posix => super::posix::analyse(text, scope),
        Dialect::PowerShell => super::powershell::analyse(text, scope),
        Dialect::Cmd => super::cmd::analyse(text, scope),
    };
    analysis.locations.stamp(dialect);
    analysis
}

pub(super) fn analyse_simple_redirects(simple: &Simple, analysis: &mut Analysis) {
    simple
        .redirects
        .iter()
        .for_each(|redirect| analysis.redirect(redirect));
}

pub(super) fn analyse_top(
    command: &str,
    dialect: Dialect,
    surroundings: &dyn Surroundings,
) -> Analysis {
    let shared = Shared::new();
    let scope = Scope {
        surroundings,
        depth: 0,
        shared: &shared,
        in_script: false,
    };
    let mut analysis = analyse_in(command, dialect, &scope);
    if analysis.runs_what_it_writes() {
        analysis.cannot_understand();
    }
    analysis
}
