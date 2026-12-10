use super::{Intent, NormalisedCommand};

fn alias_to_cmdlet(alias: &str) -> Option<&'static str> {
    Some(match alias {
        "rm" | "del" | "erase" | "ri" | "rd" | "rmdir" => "Remove-Item",
        "gc" | "type" | "cat" => "Get-Content",
        "sc" => "Set-Content",
        "ac" => "Add-Content",
        "ni" => "New-Item",
        "mi" => "Move-Item",
        "ren" | "rni" => "Rename-Item",
        "ci" => "Copy-Item",
        "iwr" | "curl" | "wget" => "Invoke-WebRequest",
        "irm" => "Invoke-RestMethod",
        "iex" => "Invoke-Expression",
        "saps" | "start" => "Start-Process",
        _ => return None,
    })
}

const DELETE_CMDLETS: &[&str] = &["Remove-Item", "Clear-Content", "Remove-ItemProperty"];
const WRITE_CMDLETS: &[&str] = &[
    "Set-Content",
    "Add-Content",
    "Out-File",
    "New-Item",
    "Move-Item",
    "Copy-Item",
    "Rename-Item",
    "Set-ItemProperty",
];
const READ_CMDLETS: &[&str] = &[
    "Get-Content",
    "Get-ChildItem",
    "Get-Item",
    "Get-ItemProperty",
];
const NETWORK_CMDLETS: &[&str] = &[
    "Invoke-WebRequest",
    "Invoke-RestMethod",
    "Start-BitsTransfer",
    "Send-MailMessage",
    "Test-NetConnection",
    "New-WebServiceProxy",
];

fn tokenise(input: &str) -> Vec<String> {
    const SEP: &str = "\u{0}SEP";
    let mut tokens = Vec::new();
    let mut buf = String::new();
    let mut quote: Option<char> = None;
    for c in input.chars() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else {
                buf.push(c);
            }
            continue;
        }
        match c {
            '"' | '\'' => quote = Some(c),
            ' ' | '\t' | '\n' => {
                if !buf.is_empty() {
                    tokens.push(std::mem::take(&mut buf));
                }
            }
            ';' | '|' | '`' => {
                if !buf.is_empty() {
                    tokens.push(std::mem::take(&mut buf));
                }
                tokens.push(SEP.to_string());
            }
            _ => buf.push(c),
        }
    }
    if !buf.is_empty() {
        tokens.push(buf);
    }
    tokens
}

fn split_pipelines(tokens: &[String]) -> Vec<Vec<String>> {
    let mut result = Vec::new();
    let mut current: Vec<String> = Vec::new();
    for tok in tokens {
        if tok == "\u{0}SEP" {
            if !current.is_empty() {
                result.push(std::mem::take(&mut current));
            }
        } else {
            current.push(tok.clone());
        }
    }
    if !current.is_empty() {
        result.push(current);
    }
    result
}

fn resolve_cmdlet(token: &str) -> String {
    if token.starts_with('-') {
        return token.to_string();
    }
    alias_to_cmdlet(&token.to_lowercase())
        .map(String::from)
        .unwrap_or_else(|| token.to_string())
}

fn matches_flag(token: &str, names: &[&str]) -> bool {
    let Some(rest) = token.strip_prefix('-') else {
        return false;
    };
    names.iter().any(|name| rest.eq_ignore_ascii_case(name))
}

fn target_path(rest: &[String]) -> String {
    let path_flag_idx = rest
        .iter()
        .position(|p| matches_flag(p, &["Path", "LiteralPath", "Destination", "FilePath"]));
    if let Some(idx) = path_flag_idx
        && let Some(value) = rest.get(idx + 1)
    {
        return value.clone();
    }
    rest.iter()
        .find(|p| !p.starts_with('-'))
        .cloned()
        .unwrap_or_default()
}

fn classify(parts: &[String]) -> Option<Intent> {
    if parts.is_empty() {
        return None;
    }
    let cmdlet = resolve_cmdlet(&parts[0]);
    let rest = &parts[1..];

    if DELETE_CMDLETS.contains(&cmdlet.as_str()) {
        let recursive = rest.iter().any(|p| matches_flag(p, &["Recurse"]));
        let force = rest.iter().any(|p| matches_flag(p, &["Force"]));
        return Some(Intent::Delete {
            path: target_path(rest),
            recursive,
            force,
        });
    }

    if WRITE_CMDLETS.contains(&cmdlet.as_str()) {
        return Some(Intent::Write {
            path: target_path(rest),
        });
    }

    if READ_CMDLETS.contains(&cmdlet.as_str()) {
        return Some(Intent::Read {
            path: target_path(rest),
        });
    }

    if NETWORK_CMDLETS.contains(&cmdlet.as_str()) {
        let uri_idx = rest
            .iter()
            .position(|p| matches_flag(p, &["Uri", "Url", "ComputerName", "To"]));
        let url = match uri_idx {
            Some(idx) => rest.get(idx + 1).cloned(),
            None => rest
                .iter()
                .find(|p| {
                    p.to_lowercase().starts_with("https://")
                        || p.to_lowercase().starts_with("http://")
                })
                .cloned(),
        };
        let method_idx = rest.iter().position(|p| matches_flag(p, &["Method"]));
        let method = method_idx.and_then(|idx| rest.get(idx + 1)).cloned();
        return Some(Intent::Network { url, method });
    }

    if cmdlet.starts_with("$env:") || cmdlet == "$env" {
        let name = cmdlet.strip_prefix("$env:").unwrap_or(&cmdlet).to_string();
        let is_write = rest.iter().any(|p| p == "=" || p.starts_with('='));
        return Some(Intent::Env {
            name,
            write: is_write,
        });
    }

    if cmdlet == "Set-Item" {
        let path_arg = target_path(rest);
        if path_arg.to_lowercase().starts_with("env:") {
            return Some(Intent::Env {
                name: path_arg[4..].to_string(),
                write: true,
            });
        }
    }

    Some(Intent::Exec {
        binary: cmdlet,
        args: rest.to_vec(),
    })
}

pub fn parse(command: &str) -> NormalisedCommand {
    let tokens = tokenise(command);
    let pipelines = split_pipelines(&tokens);
    let mut intents: Vec<Intent> = pipelines.iter().filter_map(|p| classify(p)).collect();
    if intents.is_empty() {
        intents.push(Intent::Unknown {
            raw: command.to_string(),
        });
    }
    NormalisedCommand {
        intents,
        raw: command.to_string(),
        ..NormalisedCommand::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_remove_item_recurse_force_as_delete_intent() {
        let result = parse("Remove-Item -Recurse -Force /tmp/x");
        let del = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Delete { .. }));
        assert_eq!(
            del,
            Some(&Intent::Delete {
                path: "/tmp/x".into(),
                recursive: true,
                force: true
            })
        );
    }

    #[test]
    fn resolves_rm_del_ri_aliases_to_remove_item() {
        for cmd in ["rm /tmp/x", "del /tmp/x", "ri /tmp/x"] {
            let result = parse(cmd);
            assert!(
                result
                    .intents
                    .iter()
                    .any(|i| matches!(i, Intent::Delete { .. })),
                "expected a delete intent for {cmd:?}, got {:?}",
                result.intents
            );
        }
    }

    #[test]
    fn classifies_invoke_webrequest_as_network_intent() {
        let result = parse("Invoke-WebRequest -Uri https://example.com -Method Get");
        let net = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Network { .. }));
        assert_eq!(
            net,
            Some(&Intent::Network {
                url: Some("https://example.com".into()),
                method: Some("Get".into())
            })
        );
    }

    #[test]
    fn resolves_iwr_alias_to_invoke_webrequest() {
        let result = parse("iwr https://example.com");
        assert!(
            result
                .intents
                .iter()
                .any(|i| matches!(i, Intent::Network { .. }))
        );
    }

    #[test]
    fn classifies_set_content_as_write_intent() {
        let result = parse("Set-Content -Path foo.txt -Value hi");
        let write = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Write { .. }));
        assert_eq!(
            write,
            Some(&Intent::Write {
                path: "foo.txt".into()
            })
        );
    }

    #[test]
    fn splits_pipelines_into_multiple_intents() {
        let result = parse("Get-Content foo.txt; Remove-Item foo.txt");
        assert_eq!(result.intents.len(), 2);
        assert!(matches!(result.intents[0], Intent::Read { .. }));
        assert!(matches!(result.intents[1], Intent::Delete { .. }));
    }

    #[test]
    fn env_var_assignment_is_classified_as_env_write() {
        let result = parse("$env:FOO = \"bar\"");
        assert!(
            result
                .intents
                .iter()
                .any(|i| matches!(i, Intent::Env { name, write: true } if name == "FOO"))
        );
    }

    #[test]
    fn unrecognised_cmdlet_falls_through_to_exec() {
        let result = parse("Get-Process");
        assert!(
            matches!(&result.intents[0], Intent::Exec { binary, .. } if binary == "Get-Process")
        );
    }
}
