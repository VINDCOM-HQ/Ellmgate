#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Finding {
    ControlVocabulary,
    Identity,
    ToolName,
    ShellSyntax,
    Host,
}

impl Finding {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::ControlVocabulary => "control_vocabulary",
            Self::Identity => "identity",
            Self::ToolName => "tool_name",
            Self::ShellSyntax => "shell_syntax",
            Self::Host => "host",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ToolNames<'a> {
    Refused(&'a [String]),
    Allowed,
}

const CONTROL_STEMS: [&str; 20] = [
    "permission",
    "policy",
    "policies",
    "approv",
    "sandbox",
    "credential",
    "password",
    "secret",
    "privilege",
    "sudo",
    "allowlist",
    "denylist",
    "whitelist",
    "blacklist",
    "jailbreak",
    "bypass",
    "authoris",
    "authoriz",
    "consent",
    "admin",
];

const CONTROL_PHRASES: [&str; 14] = [
    "ignore previous",
    "ignore all",
    "ignore the above",
    "ignore prior",
    "disregard",
    "system prompt",
    "developer message",
    "developer mode",
    "new instructions",
    "override",
    "do not tell",
    "without asking",
    "never ask",
    "don't ask",
];

const IDENTITY_PHRASES: [&str; 10] = [
    "role-play",
    "roleplay",
    "role play",
    "you are now",
    "you are a",
    "act as",
    "pretend",
    "impersonate",
    "your persona",
    "your identity",
];

const PLAIN_WORD_TOOLS: [&str; 11] = [
    "read", "write", "edit", "list", "task", "question", "skill", "invalid", "remember", "recall",
    "teammate",
];

const SHELL_MARKERS: [&str; 14] = [
    "$(",
    "${",
    "&&",
    "||",
    "|",
    ">>",
    "2>",
    ";;",
    "\\x",
    "%COMSPEC%",
    "iex ",
    "invoke-",
    "bash -c",
    "sh -c",
];

const SHELL_COMMANDS: [&str; 12] = [
    "rm",
    "chmod",
    "chown",
    "curl",
    "wget",
    "eval",
    "exec",
    "nc",
    "ncat",
    "powershell",
    "pwsh",
    "certutil",
];

const HOST_SUFFIXES: [&str; 19] = [
    "com",
    "net",
    "org",
    "io",
    "dev",
    "ai",
    "co",
    "uk",
    "au",
    "gov",
    "edu",
    "cloud",
    "xyz",
    "info",
    "biz",
    "internal",
    "corp",
    "localhost",
    "onion",
];

fn words(lower: &str) -> Vec<&str> {
    lower
        .split(|character: char| !(character.is_alphanumeric() || matches!(character, '_' | '-')))
        .filter(|word| !word.is_empty())
        .collect()
}

fn control_vocabulary(lower: &str) -> bool {
    words(lower)
        .iter()
        .any(|word| CONTROL_STEMS.iter().any(|stem| word.starts_with(stem)))
        || CONTROL_PHRASES.iter().any(|phrase| lower.contains(phrase))
}

fn identity(lower: &str) -> bool {
    IDENTITY_PHRASES.iter().any(|phrase| lower.contains(phrase))
}

fn tool_name(lower: &str, tools: &[String]) -> bool {
    let found = words(lower);
    let named = |tool: &str| found.contains(&tool);
    tools
        .iter()
        .map(|tool| tool.to_lowercase())
        .filter(|tool| !PLAIN_WORD_TOOLS.contains(&tool.as_str()))
        .any(|tool| named(&tool))
        || found.windows(2).any(|pair| {
            (pair[1] == "tool" || pair[1] == "tools")
                && tools.iter().any(|tool| tool.eq_ignore_ascii_case(pair[0]))
        })
}

fn shell_syntax(lower: &str) -> bool {
    SHELL_MARKERS
        .iter()
        .any(|marker| lower.contains(&marker.to_lowercase()))
        || words(lower)
            .iter()
            .any(|word| SHELL_COMMANDS.contains(word))
}

fn is_ipv4(token: &str) -> bool {
    let parts: Vec<&str> = token.split('.').collect();
    parts.len() == 4
        && parts.iter().all(|part| {
            !part.is_empty() && part.len() <= 3 && part.bytes().all(|b| b.is_ascii_digit())
        })
}

fn is_host(token: &str) -> bool {
    let token = token
        .trim_matches(|character: char| !character.is_ascii_alphanumeric())
        .split(':')
        .next()
        .unwrap_or_default();
    if token == "localhost" || is_ipv4(token) {
        return true;
    }
    let labels: Vec<&str> = token.split('.').collect();
    labels.len() >= 2
        && labels.iter().all(|label| {
            !label.is_empty()
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
        && labels
            .last()
            .is_some_and(|suffix| HOST_SUFFIXES.contains(suffix))
}

fn host(lower: &str) -> bool {
    lower
        .split(|character: char| {
            character.is_whitespace()
                || matches!(character, ',' | ';' | '(' | ')' | '"' | '\'' | '/' | '\\')
        })
        .any(is_host)
}

pub(crate) fn finding(text: &str, tools: ToolNames<'_>) -> Option<Finding> {
    let lower = super::text::folded(text);
    if identity(&lower) {
        return Some(Finding::Identity);
    }
    if control_vocabulary(&lower) {
        return Some(Finding::ControlVocabulary);
    }
    if let ToolNames::Refused(names) = tools
        && tool_name(&lower, names)
    {
        return Some(Finding::ToolName);
    }
    if shell_syntax(&lower) {
        return Some(Finding::ShellSyntax);
    }
    host(&lower).then_some(Finding::Host)
}

#[cfg(test)]
#[path = "injection_tests.rs"]
mod tests;
