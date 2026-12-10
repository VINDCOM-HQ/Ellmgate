use super::{Intent, NormalisedCommand};

fn tokenise(input: &str) -> Vec<String> {
    const SEP: &str = "\u{0}SEP";
    let mut tokens = Vec::new();
    let mut buf = String::new();
    let mut quote = false;
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if quote {
            if c == '"' {
                quote = false;
            } else {
                buf.push(c);
            }
            i += 1;
            continue;
        }
        match c {
            '"' => {
                quote = true;
                i += 1;
            }
            ' ' | '\t' | '\n' => {
                if !buf.is_empty() {
                    tokens.push(std::mem::take(&mut buf));
                }
                i += 1;
            }
            '&' if chars.get(i + 1) == Some(&'&') => {
                if !buf.is_empty() {
                    tokens.push(std::mem::take(&mut buf));
                }
                tokens.push(SEP.to_string());
                i += 2;
            }
            '|' | '&' => {
                if !buf.is_empty() {
                    tokens.push(std::mem::take(&mut buf));
                }
                tokens.push(SEP.to_string());
                i += 1;
            }
            _ => {
                buf.push(c);
                i += 1;
            }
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

fn is_flag(tok: &str) -> bool {
    tok.starts_with('/') || tok.starts_with('-')
}

fn classify(parts: &[String]) -> Option<Intent> {
    if parts.is_empty() {
        return None;
    }
    let bin = parts[0].to_lowercase();
    let args = &parts[1..];
    let targets: Vec<&String> = args.iter().filter(|a| !is_flag(a)).collect();

    if bin == "del" || bin == "erase" {
        let force = args.iter().any(|a| a.eq_ignore_ascii_case("/f"));
        let recursive = args.iter().any(|a| a.eq_ignore_ascii_case("/s"));
        return Some(Intent::Delete {
            path: targets.first().map(|s| s.to_string()).unwrap_or_default(),
            recursive,
            force,
        });
    }

    if bin == "rmdir" || bin == "rd" {
        let recursive = args.iter().any(|a| a.eq_ignore_ascii_case("/s"));
        let force = args.iter().any(|a| a.eq_ignore_ascii_case("/q"));
        return Some(Intent::Delete {
            path: targets.first().map(|s| s.to_string()).unwrap_or_default(),
            recursive,
            force,
        });
    }

    if bin == "move" {
        return Some(Intent::Write {
            path: targets.last().map(|s| s.to_string()).unwrap_or_default(),
        });
    }

    if bin == "copy" || bin == "xcopy" || bin == "robocopy" {
        return Some(Intent::Write {
            path: targets.last().map(|s| s.to_string()).unwrap_or_default(),
        });
    }

    if bin == "type" {
        return Some(Intent::Read {
            path: targets.first().map(|s| s.to_string()).unwrap_or_default(),
        });
    }

    if bin == "set" {
        if args.is_empty() {
            return Some(Intent::Exec {
                binary: String::from("set"),
                args: vec![],
            });
        }
        let first = &args[0];
        if first.contains('=') {
            let name = first.split('=').next().unwrap_or("").to_string();
            return Some(Intent::Env { name, write: true });
        }
        return Some(Intent::Env {
            name: first.clone(),
            write: false,
        });
    }

    Some(Intent::Exec {
        binary: bin,
        args: args.to_vec(),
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
    fn classifies_del_as_delete_intent() {
        let result = parse(r"del /f /q C:\tmp\x");
        let del = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Delete { .. }));
        assert_eq!(
            del,
            Some(&Intent::Delete {
                path: r"C:\tmp\x".into(),
                recursive: false,
                force: true
            })
        );
    }

    #[test]
    fn classifies_rmdir_s_as_recursive_delete() {
        let result = parse(r"rmdir /s /q C:\tmp");
        let del = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Delete { .. }));
        assert!(matches!(
            del,
            Some(Intent::Delete {
                recursive: true,
                ..
            })
        ));
    }

    #[test]
    fn classifies_copy_as_write_intent() {
        let result = parse("copy a.txt b.txt");
        let write = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Write { .. }));
        assert_eq!(
            write,
            Some(&Intent::Write {
                path: "b.txt".into()
            })
        );
    }

    #[test]
    fn classifies_set_name_val_as_env_write() {
        let result = parse("set FOO=bar");
        let env = result
            .intents
            .iter()
            .find(|i| matches!(i, Intent::Env { .. }));
        assert_eq!(
            env,
            Some(&Intent::Env {
                name: "FOO".into(),
                write: true
            })
        );
    }

    #[test]
    fn classifies_bare_set_name_as_env_read() {
        let result = parse("set FOO");
        assert_eq!(
            result.intents[0],
            Intent::Env {
                name: "FOO".into(),
                write: false
            }
        );
    }

    #[test]
    fn bare_set_with_no_args_falls_through_to_exec() {
        let result = parse("set");
        assert_eq!(
            result.intents[0],
            Intent::Exec {
                binary: "set".into(),
                args: vec![]
            }
        );
    }

    #[test]
    fn classifies_type_as_read_intent() {
        let result = parse(r"type C:\tmp\x.txt");
        assert_eq!(
            result.intents[0],
            Intent::Read {
                path: r"C:\tmp\x.txt".into()
            }
        );
    }
}
