use super::AdapterRequest;

pub(crate) const SUBCOMMAND: &str = "sandbox-exec";
pub(crate) const READ_FLAG: &str = "--read";
const WRITE_FLAG: &str = "--write";
const NET_FLAG: &str = "--net";
const HOME_FLAG: &str = "--home";
const TMP_FLAG: &str = "--tmp";
const SEPARATOR: &str = "--";
const SCRATCH_HOME: &str = "home";
const SCRATCH_TMP: &str = "tmp";

#[cfg(any(target_os = "linux", test))]
pub(crate) const READ_ONLY_SYSTEM: [&str; 13] = [
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/lib32",
    "/lib64",
    "/libx32",
    "/etc",
    "/opt",
    "/proc",
    "/sys",
    "/nix/store",
    "/run/current-system",
];

#[cfg(any(target_os = "linux", test))]
pub(crate) const DEVICES: [&str; 8] = [
    "/dev/null",
    "/dev/zero",
    "/dev/full",
    "/dev/random",
    "/dev/urandom",
    "/dev/tty",
    "/dev/ptmx",
    "/dev/pts",
];

#[cfg(target_os = "linux")]
pub(crate) const PROXY_VARIABLES: [&str; 7] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "http_proxy",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Net {
    Denied,
    Open,
}

impl Net {
    fn as_str(self) -> &'static str {
        match self {
            Self::Denied => "denied",
            Self::Open => "allowed",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "denied" => Ok(Self::Denied),
            "allowed" => Ok(Self::Open),
            _ => Err(format!("unknown sandbox network setting {value:?}")),
        }
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn sandbox_state(self) -> &'static str {
        self.as_str()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Plan {
    pub net: Net,
    pub home: String,
    pub tmp: String,
    pub read: Vec<String>,
    pub write: Vec<String>,
    pub command: Vec<String>,
}

pub(crate) fn exec_arguments(args: &[String]) -> Option<&[String]> {
    match args {
        [first, rest @ ..] if first == SUBCOMMAND => Some(rest),
        _ => None,
    }
}

fn checked_path(value: &str) -> Result<String, String> {
    let absolute = value.starts_with('/');
    let clean = !value.bytes().any(|byte| matches!(byte, 0 | b'\r' | b'\n'))
        && !value.split('/').any(|segment| segment == "..");
    if !absolute || !clean {
        return Err(format!(
            "the Landlock sandbox path {value:?} is not a clean absolute path"
        ));
    }
    let trimmed = value.trim_end_matches('/');
    Ok(if trimmed.is_empty() {
        String::from("/")
    } else {
        trimmed.to_string()
    })
}

pub(crate) fn plan_for(request: &AdapterRequest, net_denied: bool) -> Result<Plan, String> {
    let scratch = checked_path(request.state_dir)?;
    let mut write = vec![checked_path(request.workspace)?, scratch.clone()];
    if request.spec.mode != "strict" {
        write.push(String::from("/tmp"));
    }
    for path in &request.spec.allow_paths {
        write.push(checked_path(path)?);
    }
    let protected = crate::protected_locations::sandbox_paths("linux", request.home);
    if let Some(covered) = crate::protected_locations::covered_by(&protected, &write)
        .into_iter()
        .next()
    {
        return Err(format!(
            "the Landlock sandbox would let commands write the protected location {covered}; choose a narrower workspace or allowed path"
        ));
    }
    Ok(Plan {
        net: if net_denied { Net::Denied } else { Net::Open },
        home: format!("{scratch}/{SCRATCH_HOME}"),
        tmp: format!("{scratch}/{SCRATCH_TMP}"),
        read: super::harness_checks::landlock_read(
            &checked_path(request.private_root)?,
            &super::harness_checks::existing_dir,
        ),
        write,
        command: vec![
            request.shell.to_string(),
            String::from("-c"),
            request.command.to_string(),
        ],
    })
}

pub(crate) fn to_args(plan: &Plan) -> Vec<String> {
    let mut args = vec![
        String::from(SUBCOMMAND),
        String::from(NET_FLAG),
        String::from(plan.net.as_str()),
        String::from(HOME_FLAG),
        plan.home.clone(),
        String::from(TMP_FLAG),
        plan.tmp.clone(),
    ];
    for path in &plan.read {
        args.push(String::from(READ_FLAG));
        args.push(path.clone());
    }
    for path in &plan.write {
        args.push(String::from(WRITE_FLAG));
        args.push(path.clone());
    }
    args.push(String::from(SEPARATOR));
    args.extend(plan.command.iter().cloned());
    args
}

pub(crate) fn build(
    engine: String,
    request: &AdapterRequest,
    net_denied: bool,
) -> Result<(String, Vec<String>), String> {
    Ok((engine, to_args(&plan_for(request, net_denied)?)))
}

pub(crate) fn parse(args: &[String]) -> Result<Plan, String> {
    let mut net = None;
    let mut home = None;
    let mut tmp = None;
    let mut read = Vec::new();
    let mut write = Vec::new();
    let mut rest = args.iter();
    loop {
        let Some(flag) = rest.next() else {
            return Err(String::from("the Landlock sandbox has no command to run"));
        };
        if flag == SEPARATOR {
            break;
        }
        let value = rest
            .next()
            .ok_or_else(|| format!("the Landlock sandbox option {flag} has no value"))?;
        match flag.as_str() {
            NET_FLAG if net.is_none() => net = Some(Net::parse(value)?),
            HOME_FLAG if home.is_none() => home = Some(checked_path(value)?),
            TMP_FLAG if tmp.is_none() => tmp = Some(checked_path(value)?),
            READ_FLAG => read.push(checked_path(value)?),
            WRITE_FLAG => write.push(checked_path(value)?),
            _ => {
                return Err(format!(
                    "unknown or repeated Landlock sandbox option {flag}"
                ));
            }
        }
    }
    let command: Vec<String> = rest.cloned().collect();
    match command.first() {
        Some(program) if program.starts_with('/') => {}
        _ => {
            return Err(String::from(
                "the Landlock sandbox needs an absolute program",
            ));
        }
    }
    Ok(Plan {
        net: net.ok_or_else(|| String::from("the Landlock sandbox needs --net"))?,
        home: home.ok_or_else(|| String::from("the Landlock sandbox needs --home"))?,
        tmp: tmp.ok_or_else(|| String::from("the Landlock sandbox needs --tmp"))?,
        read,
        write,
        command,
    })
}

#[cfg(test)]
#[path = "landlock_tests.rs"]
mod tests;
