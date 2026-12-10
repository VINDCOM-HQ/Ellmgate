use super::{Intent, NormalisedCommand};
use std::sync::OnceLock;
use tree_sitter::{Node, Parser};

const DELETE_BINS: &[&str] = &["rm", "unlink", "shred"];
const WRITE_BINS: &[&str] = &["touch", "mkdir", "cp", "mv", "tee", "dd"];
const READ_BINS: &[&str] = &["cat", "less", "more", "head", "tail", "od", "xxd"];
const NETWORK_BINS: &[&str] = &[
    "curl", "wget", "scp", "rsync", "nc", "netcat", "ssh", "ftp", "sftp",
];

const TOKEN_KINDS: &[&str] = &[
    "command_name",
    "word",
    "string",
    "raw_string",
    "concatenation",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanonicalWord {
    pub value: String,
    pub expansion_prefixed: bool,
}

pub fn canonicalise_command_word(raw: &str) -> CanonicalWord {
    let chars: Vec<char> = raw.chars().collect();
    let mut value = String::new();
    let mut expansion_prefixed = false;
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '\'' {
            match chars[i + 1..].iter().position(|&ch| ch == '\'') {
                Some(offset) => {
                    let end = i + 1 + offset;
                    value.extend(&chars[i + 1..end]);
                    i = end + 1;
                }
                None => {
                    value.extend(&chars[i + 1..]);
                    break;
                }
            }
            continue;
        }
        if c == '"' {
            let end = chars[i + 1..]
                .iter()
                .position(|&ch| ch == '"')
                .map(|o| i + 1 + o);
            let inner_end = end.unwrap_or(chars.len());
            let inner: String = chars[i + 1..inner_end].iter().collect();
            if value.is_empty() && (inner.starts_with('$') || inner.starts_with('`')) {
                expansion_prefixed = true;
            }
            value.push_str(&inner);
            match end {
                Some(e) => i = e + 1,
                None => break,
            }
            continue;
        }
        if c == '\\' {
            if i + 1 < chars.len() {
                value.push(chars[i + 1]);
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if (c == '$' || c == '`') && value.is_empty() {
            expansion_prefixed = true;
            value.push(c);
            i += 1;
            continue;
        }
        value.push(c);
        i += 1;
    }
    CanonicalWord {
        value,
        expansion_prefixed,
    }
}

fn strip_outer_quote(s: &str) -> String {
    let mut out = s.to_string();
    if out.starts_with(['\'', '"']) {
        out.remove(0);
    }
    if out.ends_with(['\'', '"']) {
        out.pop();
    }
    out
}

fn tokens(node: &Node, source: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if !TOKEN_KINDS.contains(&child.kind()) {
            continue;
        }
        let text = child.utf8_text(source).unwrap_or("");
        if out.is_empty() {
            let CanonicalWord {
                value,
                expansion_prefixed,
            } = canonicalise_command_word(text);
            out.push(if expansion_prefixed {
                text.to_string()
            } else {
                value
            });
        } else {
            out.push(strip_outer_quote(text));
        }
    }
    out
}

fn starts_with_recursive_flag(a: &str) -> bool {
    let Some(rest) = a.strip_prefix('-') else {
        return false;
    };
    let mut chars = rest.chars();
    for c in chars.by_ref() {
        if c == 'r' {
            return true;
        }
        if !c.is_ascii_lowercase() {
            return false;
        }
    }
    false
}

fn starts_with_force_flag(a: &str) -> bool {
    let Some(rest) = a.strip_prefix('-') else {
        return false;
    };
    for c in rest.chars() {
        if c == 'f' {
            return true;
        }
        if !c.is_ascii_lowercase() {
            return false;
        }
    }
    false
}

fn is_url_like(a: &str) -> bool {
    let lower = a.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        return true;
    }
    let Some(at) = a.find('@') else { return false };
    let (user, host) = (&a[..at], &a[at + 1..]);
    let is_userinfo_char = |c: char| c.is_ascii_alphanumeric() || c == '.' || c == '-';
    !user.is_empty()
        && user.chars().all(is_userinfo_char)
        && host.chars().next().is_some_and(is_userinfo_char)
}

pub fn classify(parts: &[String]) -> Option<Intent> {
    if parts.is_empty() {
        return None;
    }
    let raw_bin = parts[0].trim();
    if raw_bin.starts_with('$') || raw_bin.starts_with('`') {
        return Some(Intent::Unknown {
            raw: parts.join(" "),
        });
    }
    let bin = raw_bin;
    let args: Vec<&str> = parts[1..]
        .iter()
        .map(String::as_str)
        .filter(|p| !p.is_empty())
        .collect();

    if DELETE_BINS.contains(&bin) {
        let recursive = args
            .iter()
            .any(|a| starts_with_recursive_flag(a) || *a == "--recursive");
        let force = args
            .iter()
            .any(|a| starts_with_force_flag(a) || *a == "--force");
        let targets: Vec<&str> = args
            .iter()
            .copied()
            .filter(|a| !a.starts_with('-'))
            .collect();
        return Some(Intent::Delete {
            path: targets.first().map(|s| s.to_string()).unwrap_or_default(),
            recursive,
            force,
        });
    }

    if WRITE_BINS.contains(&bin) {
        let targets: Vec<&str> = args
            .iter()
            .copied()
            .filter(|a| !a.starts_with('-'))
            .collect();
        return Some(Intent::Write {
            path: targets.last().map(|s| s.to_string()).unwrap_or_default(),
        });
    }

    if READ_BINS.contains(&bin) {
        let targets: Vec<&str> = args
            .iter()
            .copied()
            .filter(|a| !a.starts_with('-'))
            .collect();
        return Some(Intent::Read {
            path: targets.first().map(|s| s.to_string()).unwrap_or_default(),
        });
    }

    if NETWORK_BINS.contains(&bin) {
        let url = args.iter().find(|a| is_url_like(a)).map(|s| s.to_string());
        let method_idx = args.iter().position(|a| *a == "-X" || *a == "--request");
        let method = method_idx
            .and_then(|i| args.get(i + 1))
            .map(|s| s.to_string());
        return Some(Intent::Network { url, method });
    }

    if (bin == "export" || bin == "set")
        && let Some(assign) = args.iter().find(|a| a.contains('='))
    {
        let name = assign.split('=').next().unwrap_or("").to_string();
        return Some(Intent::Env { name, write: true });
    }

    Some(Intent::Exec {
        binary: bin.to_string(),
        args: args.into_iter().map(String::from).collect(),
    })
}

fn parser() -> Option<&'static std::sync::Mutex<Parser>> {
    static PARSER: OnceLock<Option<std::sync::Mutex<Parser>>> = OnceLock::new();
    PARSER
        .get_or_init(|| {
            let mut parser = Parser::new();
            parser
                .set_language(&tree_sitter_bash::LANGUAGE.into())
                .ok()
                .map(|()| std::sync::Mutex::new(parser))
        })
        .as_ref()
}

const COMMAND_KINDS: &[&str] = &["command", DECLARATION_KIND];
const DECLARATION_KIND: &str = "declaration_command";
const DECLARATION_ARGUMENT_KINDS: &[&str] = &["variable_assignment", "word"];

fn declaration_tokens(node: &Node, source: &[u8]) -> Vec<String> {
    let mut cursor = node.walk();
    node.children(&mut cursor)
        .enumerate()
        .filter(|(index, child)| *index == 0 || DECLARATION_ARGUMENT_KINDS.contains(&child.kind()))
        .map(|(_, child)| child.utf8_text(source).unwrap_or("").to_string())
        .collect()
}

fn node_tokens(node: &Node, source: &[u8]) -> Vec<String> {
    if node.kind() == DECLARATION_KIND {
        declaration_tokens(node, source)
    } else {
        tokens(node, source)
    }
}

fn collect_command_nodes<'a>(node: Node<'a>, out: &mut Vec<Node<'a>>) {
    if COMMAND_KINDS.contains(&node.kind()) {
        out.push(node);
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_command_nodes(child, out);
    }
}

pub fn parse(command: &str) -> NormalisedCommand {
    let fallback = || NormalisedCommand {
        intents: vec![Intent::Unknown {
            raw: command.to_string(),
        }],
        raw: command.to_string(),
        ..NormalisedCommand::default()
    };

    let Some(mutex) = parser() else {
        return fallback();
    };
    let Ok(mut guard) = mutex.lock() else {
        return fallback();
    };
    let Some(tree) = guard.parse(command, None) else {
        return fallback();
    };
    drop(guard);

    let source = command.as_bytes();
    let mut command_nodes = Vec::new();
    collect_command_nodes(tree.root_node(), &mut command_nodes);

    let mut intents: Vec<Intent> = Vec::new();
    for node in &command_nodes {
        let parts = node_tokens(node, source);
        if let Some(intent) = classify(&parts) {
            intents.push(intent);
        }
    }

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
mod canonicalise_tests {
    use super::*;

    #[test]
    fn collapses_interior_double_quote_splices_to_the_real_binary_name() {
        let w = canonicalise_command_word(r#"r""m"#);
        assert_eq!(
            w,
            CanonicalWord {
                value: "rm".into(),
                expansion_prefixed: false
            }
        );
    }

    #[test]
    fn collapses_interior_single_quote_splices_to_the_real_binary_name() {
        let w = canonicalise_command_word("r''m");
        assert_eq!(
            w,
            CanonicalWord {
                value: "rm".into(),
                expansion_prefixed: false
            }
        );
    }

    #[test]
    fn collapses_leading_and_trailing_single_quote_splices() {
        assert_eq!(
            canonicalise_command_word("'r'm"),
            CanonicalWord {
                value: "rm".into(),
                expansion_prefixed: false
            }
        );
        assert_eq!(
            canonicalise_command_word("r'm'"),
            CanonicalWord {
                value: "rm".into(),
                expansion_prefixed: false
            }
        );
    }

    #[test]
    fn removes_backslash_escapes_in_the_command_word() {
        assert_eq!(
            canonicalise_command_word("r\\m"),
            CanonicalWord {
                value: "rm".into(),
                expansion_prefixed: false
            }
        );
        assert_eq!(
            canonicalise_command_word("\\rm"),
            CanonicalWord {
                value: "rm".into(),
                expansion_prefixed: false
            }
        );
    }

    #[test]
    fn leaves_a_plain_binary_untouched() {
        assert_eq!(
            canonicalise_command_word("rm"),
            CanonicalWord {
                value: "rm".into(),
                expansion_prefixed: false
            }
        );
        assert_eq!(
            canonicalise_command_word("/usr/bin/git"),
            CanonicalWord {
                value: "/usr/bin/git".into(),
                expansion_prefixed: false
            }
        );
    }

    #[test]
    fn flags_an_unquoted_leading_expansion_as_expansion_prefixed() {
        assert!(canonicalise_command_word("$g").expansion_prefixed);
        assert!(canonicalise_command_word("${g}").expansion_prefixed);
        assert!(canonicalise_command_word("`echo rm`").expansion_prefixed);
    }

    #[test]
    fn flags_a_double_quoted_leading_expansion_as_expansion_prefixed() {
        assert!(canonicalise_command_word(r#""$g""#).expansion_prefixed);
    }

    #[test]
    fn does_not_flag_a_single_quoted_expansion_literal_no_expansion() {
        assert_eq!(
            canonicalise_command_word("'$g'"),
            CanonicalWord {
                value: "$g".into(),
                expansion_prefixed: false
            }
        );
    }

    #[test]
    fn does_not_flag_a_trailing_expansion_not_the_runtime_binary_evasion_vector() {
        assert!(!canonicalise_command_word("foo$VAR").expansion_prefixed);
    }
}

#[cfg(test)]
mod classify_tests {
    use super::*;

    fn parts(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn classifies_a_quote_spliced_rm_as_delete_bypass_closed() {
        let canon = canonicalise_command_word(r#"r""m"#);
        let intent = classify(&parts(&[&canon.value, "-rf", "/etc/passwd"]));
        assert_eq!(
            intent,
            Some(Intent::Delete {
                path: "/etc/passwd".into(),
                recursive: true,
                force: true
            })
        );
    }

    #[test]
    fn classifies_a_single_quote_spliced_rm_as_delete() {
        let canon = canonicalise_command_word("r''m");
        let intent = classify(&parts(&[&canon.value, ".env"]));
        assert!(matches!(intent, Some(Intent::Delete { path, .. }) if path == ".env"));
    }

    #[test]
    fn classifies_a_backslash_escaped_tee_as_write() {
        let canon = canonicalise_command_word("t\\ee");
        let intent = classify(&parts(&[&canon.value, ".env"]));
        assert_eq!(
            intent,
            Some(Intent::Write {
                path: ".env".into()
            })
        );
    }

    #[test]
    fn still_classifies_a_plain_rm_as_delete_no_regression() {
        let intent = classify(&parts(&["rm", "-rf", "build"]));
        assert_eq!(
            intent,
            Some(Intent::Delete {
                path: "build".into(),
                recursive: true,
                force: true
            })
        );
    }

    #[test]
    fn still_classifies_plain_git_as_exec_no_regression() {
        let intent = classify(&parts(&["git", "status"]));
        assert_eq!(
            intent,
            Some(Intent::Exec {
                binary: "git".into(),
                args: vec!["status".into()]
            })
        );
    }

    #[test]
    fn routes_dollar_g_to_unknown_rather_than_a_benign_exec() {
        let intent = classify(&parts(&["$g", "-rf", "/etc/passwd"]));
        assert!(matches!(intent, Some(Intent::Unknown { raw }) if raw.contains("$g")));
    }

    #[test]
    fn routes_brace_expansion_to_unknown() {
        let intent = classify(&parts(&["${g}", ".env"]));
        assert!(matches!(intent, Some(Intent::Unknown { .. })));
    }

    #[test]
    fn routes_a_backtick_subshell_binary_to_unknown() {
        let intent = classify(&parts(&["`echo rm`", "-rf", ".git"]));
        assert!(matches!(intent, Some(Intent::Unknown { .. })));
    }

    #[test]
    fn does_not_auto_allow_unknown_forces_literal_fallback_never_a_silent_exec() {
        let intent = classify(&parts(&["$rm", "/etc/shadow"]));
        assert!(!matches!(intent, Some(Intent::Exec { .. })));
        assert!(matches!(intent, Some(Intent::Unknown { .. })));
    }

    #[test]
    fn classifies_network_bin_with_url_and_method() {
        let intent = classify(&parts(&["curl", "https://example.com", "-X", "POST"]));
        assert_eq!(
            intent,
            Some(Intent::Network {
                url: Some("https://example.com".into()),
                method: Some("POST".into())
            })
        );
    }

    #[test]
    fn classifies_read_bin() {
        let intent = classify(&parts(&["cat", "/etc/hosts"]));
        assert!(matches!(intent, Some(Intent::Read { path }) if path == "/etc/hosts"));
    }

    #[test]
    fn classifies_export_as_env_write() {
        let intent = classify(&parts(&["export", "FOO=bar"]));
        assert_eq!(
            intent,
            Some(Intent::Env {
                name: "FOO".into(),
                write: true
            })
        );
    }

    #[test]
    fn export_without_an_assignment_falls_through_to_exec() {
        let intent = classify(&parts(&["export", "FOO"]));
        assert_eq!(
            intent,
            Some(Intent::Exec {
                binary: "export".into(),
                args: vec!["FOO".into()]
            })
        );
    }
}

#[cfg(test)]
mod parse_tests {
    use super::*;

    #[test]
    fn classifies_rm_rf_as_delete_intent() {
        let result = parse("rm -rf /tmp/x");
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
    fn classifies_curl_as_network_intent() {
        let result = parse("curl https://example.com -X POST");
        let net = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Network { .. }));
        assert_eq!(
            net,
            Some(&Intent::Network {
                url: Some("https://example.com".into()),
                method: Some("POST".into())
            })
        );
    }

    #[test]
    fn classifies_cat_as_read_intent() {
        let result = parse("cat /etc/hosts");
        assert!(
            result
                .intents
                .iter()
                .any(|i| matches!(i, Intent::Read { .. }))
        );
    }

    #[test]
    fn falls_back_to_unknown_for_unparsable_input() {
        let result = parse("@@invalid@@@");
        assert!(!result.intents.is_empty());
    }

    #[test]
    fn handles_a_pipeline_finding_the_delete_intent_among_multiple_commands() {
        let result = parse("cat foo.txt | grep bar && rm foo.txt");
        assert!(
            result
                .intents
                .iter()
                .any(|i| matches!(i, Intent::Delete { path, .. } if path == "foo.txt"))
        );
        assert!(
            result
                .intents
                .iter()
                .any(|i| matches!(i, Intent::Read { path } if path == "foo.txt"))
        );
    }

    #[test]
    fn classifies_an_exported_variable_as_an_env_write_intent() {
        let result = parse("export CONFORMANCE_INTENT_SECRET=1");
        assert!(result.intents.iter().any(|i| matches!(
            i,
            Intent::Env { name, write: true } if name == "CONFORMANCE_INTENT_SECRET"
        )));
    }

    #[test]
    fn finds_the_env_intent_of_an_export_inside_a_list() {
        let result = parse("cd build && export API_TOKEN=abc && make");
        assert!(
            result
                .intents
                .iter()
                .any(|i| matches!(i, Intent::Env { name, .. } if name == "API_TOKEN"))
        );
    }
}
