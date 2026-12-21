use super::Capability;
use super::analysis::{Analysis, Scope};
use options::Walk;

mod git_config;
mod gpg;
pub(in crate::capability) mod options;
mod tools;

use super::words::Word;
pub(in crate::capability) use git_config::{config_reads, stored_setting, stores_code};

const KUBE_CONFIG_READS: [&str; 5] = [
    "view",
    "current-context",
    "get-contexts",
    "get-clusters",
    "get-users",
];
const DOCKER_CONTEXT_READS: [&str; 4] = ["ls", "list", "inspect", "show"];
const AWS_CONFIGURE_READS: [&str; 4] = ["list", "get", "list-profiles", "export-credentials"];
const AZ_ACCOUNT_READS: [&str; 4] = ["show", "list", "list-locations", "get-access-token"];
const GCLOUD_AUTH_READS: [&str; 4] = [
    "list",
    "print-access-token",
    "print-identity-token",
    "describe",
];
const AWS_SSO_READS: [&str; 2] = ["list-accounts", "list-account-roles"];
const AZ_EXTENSION_READS: [&str; 3] = ["list", "show", "list-available"];
const GCLOUD_TRACKS: [&str; 3] = ["alpha", "beta", "preview"];
const EXTENSIONS: [&str; 4] = [".exe", ".cmd", ".bat", ".ps1"];

pub(super) fn program(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let base = lower
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(&lower)
        .to_string();
    EXTENSIONS
        .iter()
        .find_map(|extension| base.strip_suffix(extension))
        .map_or(base.clone(), str::to_string)
}

fn words(walk: &Walk) -> Vec<&str> {
    walk.positionals.iter().map(String::as_str).collect()
}

pub(super) enum Area {
    Read,
    Write,
    Partial,
    Outside,
}

pub(super) fn settled(walk: &Walk, area: Area) -> bool {
    match area {
        Area::Read => false,
        Area::Write | Area::Partial => true,
        Area::Outside => walk.blocked && walk.positionals.is_empty(),
    }
}

fn read_or_write(read: bool) -> Area {
    if read { Area::Read } else { Area::Write }
}

fn sub_area(walk: &Walk, matches: bool) -> Area {
    if matches {
        Area::Write
    } else if walk.blocked {
        Area::Partial
    } else {
        Area::Outside
    }
}

fn kubectl(name: &str, args: &[String]) -> bool {
    let walk = options::walk(args, &options::KUBECTL, 2);
    let oc = name == "oc";
    let area = match words(&walk).as_slice() {
        ["login" | "logout" | "new-project", ..] if oc => Area::Write,
        ["project", _, ..] if oc => Area::Write,
        ["project"] if oc => sub_area(&walk, false),
        ["registry", sub, ..] if oc => read_or_write(*sub != "login"),
        ["registry"] if oc => Area::Partial,
        ["config", sub, ..] => read_or_write(KUBE_CONFIG_READS.contains(sub)),
        ["config"] => Area::Partial,
        _ => Area::Outside,
    };
    settled(&walk, area)
}

fn docker(args: &[String]) -> bool {
    let walk = options::walk(args, &options::DOCKER, 2);
    let area = match words(&walk).as_slice() {
        ["login" | "logout", ..] => Area::Write,
        ["context", sub, ..] => read_or_write(DOCKER_CONTEXT_READS.contains(sub)),
        ["context"] => Area::Partial,
        _ => Area::Outside,
    };
    settled(&walk, area)
}

fn aws(args: &[String]) -> bool {
    let walk = options::walk(args, &options::AWS, 2);
    let area = match words(&walk).as_slice() {
        ["configure", sub, ..] => read_or_write(AWS_CONFIGURE_READS.contains(sub)),
        ["configure"] | ["login" | "logout", ..] => Area::Write,
        ["sso", sub, ..] => read_or_write(AWS_SSO_READS.contains(sub)),
        ["sso"] => Area::Partial,
        ["eks", sub, ..] => sub_area(&walk, *sub == "update-kubeconfig"),
        ["eks"] => sub_area(&walk, false),
        _ => Area::Outside,
    };
    settled(&walk, area)
}

fn az(args: &[String]) -> bool {
    let walk = options::walk(args, &options::AZ, 3);
    let flagged = |flags: &[&str]| args.iter().any(|arg| flags.contains(&arg.as_str()));
    let area = match words(&walk).as_slice() {
        ["login" | "logout" | "configure", ..] => Area::Write,
        ["config", sub, ..] => read_or_write(*sub == "get"),
        ["extension", sub, ..] => read_or_write(AZ_EXTENSION_READS.contains(sub)),
        ["account", sub, ..] => read_or_write(AZ_ACCOUNT_READS.contains(sub)),
        ["config" | "extension" | "account"] => Area::Partial,
        ["aks", sub, ..] => sub_area(&walk, *sub == "get-credentials"),
        ["acr", sub, ..] => sub_area(&walk, *sub == "login"),
        ["cloud", sub, ..] => sub_area(&walk, *sub == "set"),
        ["devops", sub, ..] => sub_area(&walk, matches!(*sub, "login" | "logout" | "configure")),
        ["ad", "sp", "create-for-rbac", ..] => {
            sub_area(&walk, flagged(&["--sdk-auth", "--create-cert"]))
        }
        ["aks" | "acr" | "cloud" | "devops" | "ad"] | ["ad", "sp"] => sub_area(&walk, false),
        _ => Area::Outside,
    };
    settled(&walk, area)
}

fn gcloud_area(walk: &Walk, path: &[&str]) -> Area {
    match path {
        ["auth", "application-default", sub, ..] => read_or_write(*sub == "print-access-token"),
        ["auth", "application-default"] | ["auth"] => Area::Partial,
        ["auth", sub, ..] => read_or_write(GCLOUD_AUTH_READS.contains(sub)),
        ["config", "configurations", sub, ..] => read_or_write(matches!(*sub, "list" | "describe")),
        ["config", "configurations"] | ["config"] | ["components"] => Area::Partial,
        ["config", sub, ..] => read_or_write(matches!(*sub, "list" | "get-value" | "get")),
        ["components", sub, ..] => read_or_write(!matches!(
            *sub,
            "install" | "update" | "remove" | "reinstall"
        )),
        ["compute", "config-ssh", ..] => Area::Write,
        ["container"] | ["container", "clusters"] | ["compute"] => sub_area(walk, false),
        _ => Area::Outside,
    }
}

fn gcloud(args: &[String]) -> bool {
    let walk = options::walk(args, &options::GCLOUD, 8);
    let all = words(&walk);
    let path: Vec<&str> = all
        .iter()
        .copied()
        .skip_while(|word| GCLOUD_TRACKS.contains(word))
        .collect();
    if path
        .iter()
        .any(|word| matches!(*word, "get-credentials" | "configure-docker"))
    {
        return true;
    }
    settled(&walk, gcloud_area(&walk, &path))
}

const KUBECTL_COMMANDS: [&str; 45] = [
    "get",
    "describe",
    "create",
    "apply",
    "delete",
    "edit",
    "patch",
    "replace",
    "rollout",
    "scale",
    "autoscale",
    "expose",
    "run",
    "set",
    "label",
    "annotate",
    "logs",
    "exec",
    "attach",
    "port-forward",
    "proxy",
    "cp",
    "auth",
    "debug",
    "events",
    "top",
    "cluster-info",
    "certificate",
    "cordon",
    "uncordon",
    "drain",
    "taint",
    "api-resources",
    "api-versions",
    "config",
    "plugin",
    "version",
    "explain",
    "wait",
    "diff",
    "kustomize",
    "completion",
    "alpha",
    "options",
    "help",
];

fn home() -> Option<std::path::PathBuf> {
    if cfg!(test) {
        return None;
    }
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(std::path::PathBuf::from)
}

fn kuberc_path(analysis: &Analysis, scope: &Scope<'_>) -> Option<std::path::PathBuf> {
    let assigned = analysis
        .command_env
        .iter()
        .rev()
        .find(|(name, value, _)| name == "KUBERC" && !value.is_empty())
        .map(|(_, value, _)| match value.strip_prefix("~/") {
            Some(rest) => {
                home().map_or_else(|| std::path::PathBuf::from(value), |home| home.join(rest))
            }
            None => scope.surroundings.path_of(value),
        });
    if assigned.is_some() {
        return assigned;
    }
    home()
        .map(|home| home.join(".kube").join("kuberc"))
        .filter(|path| path.is_file())
}

fn kuberc_aliases(path: &std::path::Path) -> Option<Vec<String>> {
    match super::repo_config::bounded_text(path, 1024 * 1024) {
        super::repo_config::Bounded::Text(text) => Some(
            text.lines()
                .filter_map(|line| {
                    line.trim()
                        .trim_start_matches("- ")
                        .strip_prefix("name:")
                        .map(|name| name.trim().trim_matches(['"', '\'']).to_string())
                })
                .collect(),
        ),
        _ => None,
    }
}

pub(super) fn kuberc(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    let texts: Vec<String> = args.iter().map(|word| word.text.clone()).collect();
    let walk = options::walk(&texts, &options::KUBECTL, 1);
    let Some(sub) = walk.positionals.first() else {
        return;
    };
    if KUBECTL_COMMANDS.contains(&sub.as_str()) {
        return;
    }
    let Some(path) = kuberc_path(analysis, scope) else {
        return;
    };
    let aliased = kuberc_aliases(&path).is_none_or(|names| names.iter().any(|name| name == sub));
    if aliased {
        analysis.add(Capability::ArbitraryCode);
        analysis.exhausted();
    }
}

fn informational(args: &[String]) -> bool {
    args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--version" | "--help" | "-h" | "-v" | "version" | "help"
        )
    })
}

fn docker_helper(args: &[String]) -> bool {
    !informational(args)
        && !args
            .iter()
            .find(|arg| !arg.starts_with('-'))
            .is_some_and(|action| matches!(action.as_str(), "list" | "get"))
}

const TOOLS: [&str; 19] = [
    "kubectl",
    "oc",
    "helm",
    "docker",
    "podman",
    "aws",
    "az",
    "gcloud",
    "gpg",
    "gpg2",
    "ssh-keygen",
    "ssh-add",
    "ssh-copy-id",
    "security",
    "keyring",
    "cmdkey",
    "certutil",
    "ssh",
    "scp",
];

pub(super) fn is_tool(name: &str) -> bool {
    let name = program(name);
    TOOLS.contains(&name.as_str())
        || name.starts_with("docker-credential-")
        || name.starts_with("git-credential-")
}

pub(super) fn writes(name: &str, args: &[Word]) -> bool {
    let args: Vec<String> = args.iter().map(|word| word.text.clone()).collect();
    let name = program(name);
    match name.as_str() {
        "kubectl" | "oc" => kubectl(&name, &args),
        "docker" | "podman" => docker(&args),
        "aws" => aws(&args),
        "az" => az(&args),
        "gcloud" => gcloud(&args),
        "ssh-copy-id" => true,
        name if name.starts_with("docker-credential-") => docker_helper(&args),
        _ => tools::writes(&name, &args),
    }
}

pub(super) fn record(name: &str, args: &[Word], analysis: &mut Analysis) {
    if writes(name, args) {
        analysis.add(Capability::CredentialStoreWrite);
    }
    let name = program(name);
    if name.starts_with("gpg") {
        gpg::gpg_output(args, analysis);
    }
    if name == "certutil" {
        tools::certutil_outputs(args, analysis);
    }
    if name == "ssh-keygen" {
        tools::key_files(args, analysis);
    }
}
