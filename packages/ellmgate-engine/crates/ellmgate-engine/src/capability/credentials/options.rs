pub(in crate::capability) struct Globals {
    pub(super) values: &'static [&'static str],
    pub(super) flags: &'static [&'static str],
}

pub(super) const KUBECTL: Globals = Globals {
    values: &[
        "-n",
        "--namespace",
        "--context",
        "--cluster",
        "--user",
        "--kubeconfig",
        "-s",
        "--server",
        "--token",
        "--as",
        "--as-group",
        "--as-uid",
        "--request-timeout",
        "-v",
        "--v",
        "--certificate-authority",
        "--client-certificate",
        "--client-key",
        "--cache-dir",
        "--tls-server-name",
        "--username",
        "--password",
        "--profile",
        "--profile-output",
        "--log-flush-frequency",
        "--vmodule",
        "-o",
        "--output",
        "-l",
        "--selector",
    ],
    flags: &[
        "-A",
        "--all-namespaces",
        "-w",
        "--watch",
        "--insecure-skip-tls-verify",
        "--match-server-version",
        "--warnings-as-errors",
        "--disable-compression",
        "-h",
        "--help",
    ],
};

pub(in crate::capability) const DOCKER: Globals = Globals {
    values: &[
        "-H",
        "--host",
        "--context",
        "-c",
        "--config",
        "-l",
        "--log-level",
        "--tlscacert",
        "--tlscert",
        "--tlskey",
    ],
    flags: &[
        "--tls",
        "--tlsverify",
        "-D",
        "--debug",
        "-v",
        "--version",
        "-h",
        "--help",
    ],
};

pub(super) const AWS: Globals = Globals {
    values: &[
        "--region",
        "--profile",
        "--output",
        "--endpoint-url",
        "--query",
        "--ca-bundle",
        "--cli-read-timeout",
        "--cli-connect-timeout",
        "--cli-binary-format",
        "--color",
    ],
    flags: &[
        "--cli-auto-prompt",
        "--debug",
        "--no-verify-ssl",
        "--no-paginate",
        "--no-sign-request",
        "--no-cli-pager",
        "--no-cli-auto-prompt",
        "--version",
        "help",
    ],
};

pub(super) const AZ: Globals = Globals {
    values: &["-o", "--output", "--subscription", "--query"],
    flags: &[
        "--only-show-errors",
        "--debug",
        "--verbose",
        "-h",
        "--help",
        "--version",
    ],
};

pub(super) const GCLOUD: Globals = Globals {
    values: &[
        "--project",
        "--account",
        "--configuration",
        "--format",
        "--verbosity",
        "--impersonate-service-account",
        "--billing-project",
        "--flags-file",
        "--flatten",
        "--access-token-file",
        "--trace-token",
    ],
    flags: &[
        "--quiet",
        "-q",
        "--log-http",
        "--no-user-output-enabled",
        "--user-output-enabled",
        "-h",
        "--help",
        "--version",
    ],
};

pub(super) const GIT: Globals = Globals {
    values: &[
        "-C",
        "-c",
        "--git-dir",
        "--work-tree",
        "--namespace",
        "--config-env",
        "--super-prefix",
        "--attr-source",
    ],
    flags: &[
        "--no-pager",
        "-p",
        "--paginate",
        "-P",
        "--bare",
        "--no-replace-objects",
        "--literal-pathspecs",
        "--glob-pathspecs",
        "--noglob-pathspecs",
        "--icase-pathspecs",
        "--no-optional-locks",
        "--no-advice",
        "--version",
        "--help",
        "--exec-path",
        "-h",
        "-v",
        "--html-path",
        "--man-path",
        "--info-path",
    ],
};

pub(in crate::capability) struct Walk {
    pub(in crate::capability) positionals: Vec<String>,
    pub(in crate::capability) indices: Vec<usize>,
    pub(in crate::capability) blocked: bool,
}

fn attached_short(arg: &str, values: &[&str]) -> bool {
    values.iter().any(|value| {
        value.len() == 2 && !value.starts_with("--") && arg.len() > 2 && arg.starts_with(value)
    })
}

pub(in crate::capability) fn walk(args: &[String], globals: &Globals, needed: usize) -> Walk {
    let mut walked = Walk {
        positionals: Vec::new(),
        indices: Vec::new(),
        blocked: false,
    };
    let mut index = 0;
    while index < args.len() && walked.positionals.len() < needed {
        let at = index;
        let arg = args[index].as_str();
        index += 1;
        if arg == "--" {
            for (offset, rest) in args[index..].iter().enumerate().take(needed) {
                walked.positionals.push(rest.clone());
                walked.indices.push(index + offset);
            }
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            walked.positionals.push(arg.to_string());
            walked.indices.push(at);
            continue;
        }
        let name = arg.split_once('=').map_or(arg, |(name, _)| name);
        if globals.values.contains(&name) {
            if !arg.contains('=') {
                index += 1;
            }
            continue;
        }
        if globals.flags.contains(&name) || attached_short(arg, globals.values) {
            continue;
        }
        if arg.starts_with("--") && arg.contains('=') {
            continue;
        }
        walked.blocked = true;
        break;
    }
    walked
}

pub(super) fn resolve<'a>(given: &str, known: &[&'a str]) -> Option<&'a str> {
    if let Some(exact) = known.iter().find(|name| **name == given) {
        return Some(exact);
    }
    let mut candidates = known.iter().filter(|name| name.starts_with(given));
    let first = candidates.next()?;
    candidates.next().is_none().then_some(*first)
}
