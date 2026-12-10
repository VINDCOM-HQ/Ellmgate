use std::sync::OnceLock;
use std::time::Duration;

use regex::Regex;

use super::GateContext;

const BLOCK_TIMEOUT: Duration = Duration::from_secs(120);

fn cached(cell: &'static OnceLock<Option<Regex>>, pattern: &str) -> Option<&'static Regex> {
    cell.get_or_init(|| Regex::new(pattern).ok()).as_ref()
}

fn args_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    cached(&RE, r#"(?i)\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+"#)
}

fn placeholder_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    cached(&RE, r"\$(\d+)")
}

fn shell_block_regex() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    cached(&RE, r"!`([^`]+)`")
}

fn trim_quotes(value: &str) -> String {
    let mut result = value;
    if let Some(stripped) = result
        .strip_prefix('"')
        .or_else(|| result.strip_prefix('\''))
    {
        result = stripped;
    }
    if let Some(stripped) = result
        .strip_suffix('"')
        .or_else(|| result.strip_suffix('\''))
    {
        result = stripped;
    }
    result.to_string()
}

pub(super) fn parse_command_args(arguments: &str) -> Vec<String> {
    args_regex()
        .map(|regex| {
            regex
                .find_iter(arguments)
                .map(|found| trim_quotes(found.as_str()))
                .collect()
        })
        .unwrap_or_default()
}

struct Placeholders {
    last: usize,
    has_positional: bool,
    uses_arguments: bool,
}

fn scan(template: &str) -> Placeholders {
    let positions: Vec<usize> = placeholder_regex()
        .map(|regex| {
            regex
                .captures_iter(template)
                .filter_map(|capture| capture.get(1)?.as_str().parse::<usize>().ok())
                .collect()
        })
        .unwrap_or_default();
    Placeholders {
        last: positions.iter().copied().max().unwrap_or(0),
        has_positional: !positions.is_empty(),
        uses_arguments: template.contains("$ARGUMENTS"),
    }
}

fn substitute_segment(
    segment: &str,
    args: &[String],
    arguments: &str,
    found: &Placeholders,
) -> String {
    let with_args = match placeholder_regex() {
        Some(regex) => regex
            .replace_all(segment, |capture: &regex::Captures| {
                let position: usize = capture[1].parse().unwrap_or(0);
                if position == 0 || position > args.len() {
                    return String::new();
                }
                if position == found.last {
                    args[position - 1..].join(" ")
                } else {
                    args[position - 1].clone()
                }
            })
            .into_owned(),
        None => segment.to_string(),
    };
    with_args.replace("$ARGUMENTS", arguments)
}

fn append_unused_arguments(rendered: String, arguments: &str, found: &Placeholders) -> String {
    if !found.has_positional && !found.uses_arguments && !arguments.trim().is_empty() {
        format!("{rendered}\n\n{arguments}")
    } else {
        rendered
    }
}

pub(super) fn substitute_placeholders(template: &str, args: &[String], arguments: &str) -> String {
    let found = scan(template);
    append_unused_arguments(
        substitute_segment(template, args, arguments, &found),
        arguments,
        &found,
    )
}

pub(super) struct BlockContext<'a> {
    pub gate: GateContext<'a>,
    pub worktree: &'a str,
    pub cwd: &'a str,
}

fn refuses_cmd_argument_expansion(shell: &str, block: &str) -> bool {
    crate::shell_cwd_probe::classify(shell) == crate::shell_cwd_probe::ShellFamily::Cmd
        && block.to_lowercase().contains("%arguments")
}

async fn run_block(
    context: &BlockContext<'_>,
    block: &str,
    args: &[String],
    arguments: &str,
) -> String {
    let shell = match crate::tools::trusted_program::shell_program(
        crate::tools::shell_invocation::platform_shell(),
    ) {
        Ok(shell) => shell,
        Err(error) => return format!("Error executing command: {error}"),
    };
    if refuses_cmd_argument_expansion(&shell, block) {
        return String::from(
            "Error executing command: cmd.exe re-parses %ARGUMENTS% as commands, so template blocks cannot reference it",
        );
    }
    if let Err((error, _)) =
        super::authorise_bash_command(&context.gate, block, &shell, context.cwd).await
    {
        return format!("Error executing command: {error}");
    }
    let workspace =
        crate::tools::governed_shell::project_root(context.worktree, context.gate.directory);
    let block = block.to_string();
    let args = args.to_vec();
    let env = vec![(String::from("ARGUMENTS"), arguments.to_string())];
    let cwd = context.cwd.to_string();
    let directory = context.gate.directory.to_string();
    let session_id = context.gate.session_id.to_string();
    let outcome = crate::blocking::spawn_blocking(move || {
        crate::tools::governed_shell::run(&crate::tools::governed_shell::ShellRun {
            shell: &shell,
            command: &block,
            profile: crate::tools::shell_invocation::ShellProfile::Plain,
            positional: &args,
            extra_env: &env,
            base_env: None,
            workspace: &workspace,
            cwd: &cwd,
            web_policy_directory: Some(&directory),
            timeout: Some(BLOCK_TIMEOUT),
            cancel: None,
            stop_session: None,
            background_owner: (!session_id.is_empty()).then_some(
                crate::tools::governed_shell::BackgroundOwner {
                    session_id: &session_id,
                    description: &block,
                },
            ),
        })
    })
    .await;
    match outcome {
        Ok(Ok(ran)) => ran.stdout,
        Ok(Err(error)) => format!("Error executing command: {error}"),
        Err(error) => format!("Error executing command: {error}"),
    }
}

pub(super) async fn render(template: &str, arguments: &str, context: &BlockContext<'_>) -> String {
    let args = parse_command_args(arguments);
    let found = scan(template);
    let Some(blocks) = shell_block_regex() else {
        return substitute_placeholders(template, &args, arguments);
    };
    let mut rendered = String::new();
    let mut cursor = 0;
    for capture in blocks.captures_iter(template) {
        let (Some(whole), Some(body)) = (capture.get(0), capture.get(1)) else {
            continue;
        };
        rendered.push_str(&substitute_segment(
            &template[cursor..whole.start()],
            &args,
            arguments,
            &found,
        ));
        rendered.push_str(&run_block(context, body.as_str(), &args, arguments).await);
        cursor = whole.end();
    }
    rendered.push_str(&substitute_segment(
        &template[cursor..],
        &args,
        arguments,
        &found,
    ));
    append_unused_arguments(rendered, arguments, &found)
}

#[cfg(test)]
#[path = "prompt_template_tests.rs"]
mod tests;
