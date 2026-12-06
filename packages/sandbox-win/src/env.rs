use crate::args::Args;
use crate::launch_plan::ContainerNetwork;

const INHERITED: [&str; 24] = [
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "COMSPEC",
    "WINDIR",
    "OS",
    "PROCESSOR_ARCHITECTURE",
    "NUMBER_OF_PROCESSORS",
    "PROGRAMDATA",
    "ALLUSERSPROFILE",
    "PUBLIC",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",
    "COMMONPROGRAMW6432",
    "LOCALAPPDATA",
    "APPDATA",
    "USERNAME",
    "USERDOMAIN",
    "COMPUTERNAME",
    "PSMODULEPATH",
];

pub fn build_account_env(args: &Args) -> Vec<(String, String)> {
    let mut out = common_env(args);
    if args.network() == crate::args::Network::Open {
        out.push(("ELLMGATE_SANDBOX_NET".to_string(), "allowed".to_string()));
    } else {
        out.push(("NO_NETWORK".to_string(), "1".to_string()));
        out.push(("ELLMGATE_SANDBOX_NET".to_string(), "denied".to_string()));
    }
    out
}

pub fn build_appcontainer_env(args: &Args, network: ContainerNetwork) -> Vec<(String, String)> {
    let mut out = common_env(args);
    if network.is_open() {
        out.push(("ELLMGATE_SANDBOX_NET".to_string(), "allowed".to_string()));
        return out;
    }
    let Some(port) = network.proxy_http_port() else {
        out.push(("NO_NETWORK".to_string(), "1".to_string()));
        out.push(("ELLMGATE_SANDBOX_NET".to_string(), "denied".to_string()));
        return out;
    };
    let proxy_url = format!("http://127.0.0.1:{port}");
    for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
        out.push((key.to_string(), proxy_url.clone()));
    }
    out.push(("NO_PROXY".to_string(), "".to_string()));
    out.push(("no_proxy".to_string(), "".to_string()));
    out.push((
        "ELLMGATE_SANDBOX_NET".to_string(),
        "appcontainer-proxy".to_string(),
    ));
    out
}

pub fn build_env_block(vars: &[(String, String)]) -> Vec<u16> {
    let mut out: Vec<u16> = Vec::new();
    for (k, v) in vars {
        for w in k.encode_utf16() {
            out.push(w);
        }
        out.push('=' as u16);
        for w in v.encode_utf16() {
            out.push(w);
        }
        out.push(0);
    }
    out.push(0);
    out
}

fn inherited_pairs<F>(lookup: F) -> Vec<(String, String)>
where
    F: Fn(&str) -> Option<String>,
{
    INHERITED
        .iter()
        .filter_map(|name| lookup(name).map(|value| (name.to_string(), value)))
        .filter(|(_, value)| !value.is_empty())
        .collect()
}

fn common_env(args: &Args) -> Vec<(String, String)> {
    let state = args.state_dir.to_string_lossy().into_owned();
    let home = args.home.to_string_lossy().into_owned();
    let fixed = [
        ("NoDefaultCurrentDirectoryInExePath", "1".to_string()),
        ("HOME", home.clone()),
        ("USERPROFILE", home),
        ("TEMP", state.clone()),
        ("TMP", state.clone()),
        (
            "ELLMGATE_WORKSPACE",
            args.workspace.to_string_lossy().into_owned(),
        ),
        ("ELLMGATE_STATE_DIR", state),
    ];
    fixed
        .into_iter()
        .map(|(key, value)| (key.to_string(), value))
        .chain(inherited_pairs(|name| std::env::var(name).ok()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    fn args() -> Args {
        args_with(&[])
    }

    fn args_with(extra: &[&str]) -> Args {
        let base = [
            "ellmgate-sandbox",
            "--mode",
            "workspace",
            "--workspace",
            r"C:\ws",
            "--state-dir",
            r"C:\state",
            "--home",
            r"C:\home",
            "--shell",
            "cmd.exe",
        ];
        Args::try_parse_from(
            base.iter()
                .chain(extra.iter())
                .chain(["--", "dir"].iter())
                .copied(),
        )
        .expect("should parse")
    }

    const PROXY: ContainerNetwork = ContainerNetwork::Proxy {
        http: 8080,
        socks: 8081,
    };

    fn value<'a>(env: &'a [(String, String)], key: &str) -> Option<&'a str> {
        env.iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn every_child_environment_stops_cmd_from_running_programs_in_its_cwd() {
        for env in [
            build_account_env(&args_with(&["--allow-net"])),
            build_appcontainer_env(&args(), PROXY),
            build_appcontainer_env(&args(), ContainerNetwork::Denied),
            build_appcontainer_env(
                &args(),
                ContainerNetwork::Open(crate::launch_plan::LocalReach::Allowed),
            ),
        ] {
            assert_eq!(value(&env, "NoDefaultCurrentDirectoryInExePath"), Some("1"));
        }
    }

    #[test]
    fn temporary_files_go_to_the_writable_state_folder() {
        for env in [
            build_account_env(&args_with(&["--allow-net"])),
            build_appcontainer_env(&args(), ContainerNetwork::Denied),
            build_appcontainer_env(
                &args(),
                ContainerNetwork::Open(crate::launch_plan::LocalReach::Allowed),
            ),
        ] {
            assert_eq!(value(&env, "TEMP"), Some(r"C:\state"));
            assert_eq!(value(&env, "TMP"), Some(r"C:\state"));
        }
    }

    #[test]
    fn an_offline_account_child_is_told_the_network_is_off() {
        let offline = build_account_env(&args());
        assert_eq!(value(&offline, "ELLMGATE_SANDBOX_NET"), Some("denied"));
        assert_eq!(value(&offline, "NO_NETWORK"), Some("1"));
        let online = build_account_env(&args_with(&["--allow-net"]));
        assert_eq!(value(&online, "ELLMGATE_SANDBOX_NET"), Some("allowed"));
        assert_eq!(value(&online, "NO_NETWORK"), None);
    }

    #[test]
    fn a_network_denied_child_gets_no_proxy_and_is_told_the_network_is_off() {
        let denied = build_appcontainer_env(&args(), ContainerNetwork::Denied);
        assert_eq!(value(&denied, "ELLMGATE_SANDBOX_NET"), Some("denied"));
        assert_eq!(value(&denied, "HTTP_PROXY"), None);
        let proxied = build_appcontainer_env(&args(), PROXY);
        assert_eq!(value(&proxied, "HTTP_PROXY"), Some("http://127.0.0.1:8080"));
        assert_eq!(
            value(&proxied, "ELLMGATE_SANDBOX_NET"),
            Some("appcontainer-proxy")
        );
    }

    #[test]
    fn an_open_container_child_is_told_the_network_is_open_and_gets_no_proxy() {
        let open = build_appcontainer_env(
            &args(),
            ContainerNetwork::Open(crate::launch_plan::LocalReach::Allowed),
        );
        assert_eq!(value(&open, "ELLMGATE_SANDBOX_NET"), Some("allowed"));
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "NO_NETWORK"] {
            assert_eq!(value(&open, key), None, "{key}");
        }
    }

    #[test]
    fn the_variables_an_appcontainer_launch_needs_are_passed_through_when_set() {
        let pairs = inherited_pairs(|name| match name {
            "LOCALAPPDATA" => Some(r"C:\Users\u\AppData\Local".to_string()),
            "APPDATA" => Some(String::new()),
            _ => None,
        });
        assert_eq!(
            pairs,
            vec![(
                "LOCALAPPDATA".to_string(),
                r"C:\Users\u\AppData\Local".to_string()
            )]
        );
    }
}
