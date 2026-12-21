use super::analysis::{Analysis, Dialect};
use super::controls_contract::{Options, Program, allow_list};
use super::options::{self, Matching, Spec, Style, Token};
use super::sed_script;
use super::words::{Word, is_path_like, program_name};

const TEST_RULE: &str = "test_expression_safe";
const TEST_BINARY: &[&str] = &[
    "=", "==", "!=", "<", ">", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef", "-a",
    "-o",
];

fn flag_matches(dialect: Dialect, word: &str, flag: &str) -> bool {
    if word.eq_ignore_ascii_case(flag) {
        return true;
    }
    if flag.starts_with("--") {
        return word
            .split_once('=')
            .is_some_and(|(name, _)| name.eq_ignore_ascii_case(flag));
    }
    dialect == Dialect::Cmd
        && word
            .to_lowercase()
            .starts_with(&format!("{}:", flag.to_lowercase()))
}

fn is_flag(dialect: Dialect, word: &Word) -> bool {
    match dialect {
        Dialect::Cmd => word.text.starts_with('/') && word.text.len() > 1,
        Dialect::Posix | Dialect::PowerShell => word.is_flag(),
    }
}

fn split(dialect: Dialect, args: &[Word]) -> (Vec<&str>, Vec<&Word>) {
    let mut flags = Vec::new();
    let mut operands = Vec::new();
    for word in args {
        if is_flag(dialect, word) {
            flags.push(word.text.as_str());
        } else {
            operands.push(word);
        }
    }
    (flags, operands)
}

fn any_flag(dialect: Dialect, flags: &[&str], wanted: &[String]) -> bool {
    flags.iter().any(|flag| {
        wanted
            .iter()
            .any(|candidate| flag_matches(dialect, flag, candidate))
    })
}

fn is_block(word: &Word) -> bool {
    word.text.starts_with('{')
}

fn script_block(program: &Program, operands: &[&Word]) -> Result<(), String> {
    let invokes = program.name.eq_ignore_ascii_case("ForEach-Object");
    match operands
        .iter()
        .find(|word| !is_block(word) && invokes && !string_method_allowed(&word.text))
    {
        Some(member) => Err(format!("{} {} is not read-only", program.name, member.text)),
        None => Ok(()),
    }
}

fn sed_scripts(tokens: &[Token], operands: &[&Word]) -> Result<(), String> {
    let given = options::values(tokens, &["-e", "--expression"]);
    let scripts: Vec<&Word> = if given.is_empty() {
        operands.first().copied().into_iter().collect()
    } else {
        given
    };
    for script in scripts {
        if script.dynamic || script.split {
            return Err(String::from("sed has a dynamic script"));
        }
        if !sed_script::analyse(&script.text).read_only() {
            return Err(String::from("sed script runs a command or writes a file"));
        }
    }
    Ok(())
}

fn test_operator(word: &Word) -> bool {
    !word.dynamic
        && (word.text.starts_with('-')
            || word.text == "!"
            || TEST_BINARY.contains(&word.text.as_str()))
}

fn test_expression(args: &[Word]) -> Result<(), String> {
    let words: Vec<&Word> = match args.split_last() {
        Some((last, rest)) if last.text == "]" && !last.dynamic => rest.iter().collect(),
        _ => args.iter().collect(),
    };
    for (index, word) in words.iter().enumerate() {
        if !(word.dynamic || word.split) {
            continue;
        }
        let previous = index > 0 && test_operator(words[index - 1]);
        let next = words
            .get(index + 1)
            .is_some_and(|next| !next.dynamic && TEST_BINARY.contains(&next.text.as_str()));
        let alone = words.len() == 1;
        if word.split || words.len() > 4 || !(previous || next || alone) {
            return Err(String::from(
                "test has an argument that can become an operator",
            ));
        }
    }
    Ok(())
}

fn operand_rule(
    program: &Program,
    rule: &str,
    args: &[Word],
    operands: &[&Word],
    tokens: &[Token],
) -> Result<(), String> {
    match rule {
        "script_block_read_only" => script_block(program, operands),
        "date_format_only" if operands.iter().all(|word| word.text.starts_with('+')) => Ok(()),
        "date_format_only" => Err(String::from("date can only print")),
        "set_display_only"
            if args.iter().all(|word| {
                !word.text.contains('=') && !matches!(word.lower().as_str(), "/a" | "/p")
            }) =>
        {
            Ok(())
        }
        "set_display_only" => Err(String::from("set can only display")),
        "sed_script_no_execute_or_write" => sed_scripts(tokens, operands),
        TEST_RULE => test_expression(args),
        other => super::readonly_rules::rule(program, other, args, operands)
            .unwrap_or_else(|| Err(format!("{} has an unknown argument rule", program.name))),
    }
}

fn limits(
    program: &Program,
    has_flag: impl Fn(&[String]) -> bool,
    operands: &[&Word],
) -> Result<(), String> {
    if !program.required_any_flag.is_empty() && !has_flag(&program.required_any_flag) {
        return Err(format!("{} needs a listing flag", program.name));
    }
    if !operands.is_empty()
        && !program.operands_require_any_flag.is_empty()
        && !has_flag(&program.operands_require_any_flag)
    {
        return Err(format!("{} with operands changes something", program.name));
    }
    if !program.first_operand.is_empty()
        && !operands
            .first()
            .is_some_and(|first| program.first_operand.contains(&first.text))
    {
        return Err(format!("{} form is not read-only", program.name));
    }
    if program
        .max_operands
        .is_some_and(|limit| operands.len() > limit)
    {
        return Err(format!("{} has too many operands", program.name));
    }
    Ok(())
}

const VARIABLE_PARAMETERS: &[&str] = &[
    "outvariable",
    "pipelinevariable",
    "errorvariable",
    "warningvariable",
    "informationvariable",
];
const VARIABLE_ALIASES: &[&str] = &["ov", "pv", "ev", "wv", "iv"];
const DASHES: &[char] = &['-', '\u{2013}', '\u{2014}', '\u{2015}'];

fn sets_variable(word: &Word) -> bool {
    let Some(body) = word.text.strip_prefix(DASHES) else {
        return false;
    };
    let name = body.split(':').next().unwrap_or(body).to_lowercase();
    VARIABLE_ALIASES.contains(&name.as_str())
        || (name.len() >= 4
            && VARIABLE_PARAMETERS
                .iter()
                .any(|parameter| parameter.starts_with(&name)))
}

fn admits_by_flags(dialect: Dialect, program: &Program, args: &[Word]) -> Result<(), String> {
    let loops = program.operand_rule.as_deref() == Some(super::readonly_rules::FOR_RULE);
    if program.constrained() && !loops && args.iter().any(|word| word.dynamic && !is_block(word)) {
        return Err(format!("{} has a dynamic argument", program.name));
    }
    if dialect == Dialect::PowerShell
        && let Some(word) = args.iter().find(|word| !word.quoted && sets_variable(word))
    {
        return Err(format!("{} {} sets a variable", program.name, word.text));
    }
    let (flags, operands) = split(dialect, args);
    let denied = flags.iter().find(|flag| {
        program
            .denied_flags
            .iter()
            .any(|denied| flag_matches(dialect, flag, denied))
            || program
                .denied_flag_prefixes
                .iter()
                .any(|prefix| flag.starts_with(prefix.as_str()))
    });
    if let Some(flag) = denied {
        return Err(format!("{} {flag} is not read-only", program.name));
    }
    limits(
        program,
        |wanted| any_flag(dialect, &flags, wanted),
        &operands,
    )?;
    match program.operand_rule.as_deref() {
        Some(rule) => operand_rule(program, rule, args, &operands, &[]),
        None => Ok(()),
    }
}

fn style(options: &Options) -> Option<Style> {
    match options.style.as_deref() {
        None | Some("gnu") => Some(Style::Gnu),
        Some("posix") => Some(Style::Posix),
        Some("words") => Some(Style::Words),
        _ => None,
    }
}

fn strings(values: &[String]) -> Vec<&str> {
    values.iter().map(String::as_str).collect()
}

pub(super) fn listed_tokens(
    options: &Options,
    args: &[Word],
    leading: bool,
) -> Option<(Vec<Token>, Option<usize>)> {
    let long = strings(&options.long);
    let long_value = strings(&options.long_value);
    let long_optional = strings(&options.long_optional);
    let long_two_values = strings(&options.long_two_values);
    let spec = Spec {
        style: style(options)?,
        short: &options.short,
        short_value: &options.short_value,
        short_optional: &options.short_optional,
        long: &long,
        long_value: &long_value,
        long_optional: &long_optional,
        long_two_values: &long_two_values,
        numeric: options.numeric,
    };
    Some(if leading {
        options::leading(args, &spec, Matching::Exact)
    } else {
        (options::parse(args, &spec, Matching::Exact), None)
    })
}

fn admits_listed(program: &Program, args: &[Word]) -> Result<(), String> {
    let listed = program.options.clone().unwrap_or_default();
    if listed.style.as_deref() == Some("any") {
        if let Some(word) = args.iter().find(|word| denied_word(program, word)) {
            return Err(format!("{} {} is not read-only", program.name, word.text));
        }
        let operands: Vec<&Word> = args.iter().collect();
        return limits(program, |_| false, &operands);
    }
    let Some((tokens, _)) = listed_tokens(&listed, args, false) else {
        return Err(format!("{} has an unknown option style", program.name));
    };
    let test_rule = program.operand_rule.as_deref() == Some(TEST_RULE);
    let refuses_dynamic = program.constrained() && !test_rule;
    let mut operands = Vec::new();
    for token in &tokens {
        match token {
            Token::Unknown(flag) => {
                return Err(format!(
                    "{} {flag} is not on the read-only list",
                    program.name
                ));
            }
            Token::Dynamic(_) if refuses_dynamic => {
                return Err(format!("{} has a dynamic argument", program.name));
            }
            Token::Dynamic(word) | Token::Operand(word) => operands.push(word),
            Token::Flag { names, .. } => {
                if let Some(name) = names
                    .iter()
                    .find(|name| program.denied_flags.contains(name))
                {
                    return Err(format!("{} {name} is not read-only", program.name));
                }
            }
        }
    }
    if let Some(word) = args.iter().find(|word| {
        program
            .denied_flag_prefixes
            .iter()
            .any(|prefix| word.text.starts_with(prefix.as_str()))
    }) {
        return Err(format!("{} {} is not read-only", program.name, word.text));
    }
    limits(
        program,
        |wanted| wanted.iter().any(|flag| options::has(&tokens, flag)),
        &operands,
    )?;
    match program.operand_rule.as_deref() {
        Some(rule) => operand_rule(program, rule, args, &operands, &tokens),
        None => Ok(()),
    }
}

fn denied_word(program: &Program, word: &Word) -> bool {
    let name = word
        .text
        .split_once('=')
        .map_or(word.text.as_str(), |(name, _)| name);
    program.denied_flags.iter().any(|flag| flag == name)
        || program
            .denied_flag_prefixes
            .iter()
            .any(|prefix| word.text.starts_with(prefix.as_str()))
}

fn admits_subcommand(dialect: Dialect, program: &Program, args: &[Word]) -> Result<(), String> {
    let listed = program.options.clone().unwrap_or_default();
    let Some((tokens, index)) = listed_tokens(&listed, args, true) else {
        return Err(format!("{} has an unknown option style", program.name));
    };
    if let Some(token) = tokens
        .iter()
        .find(|token| matches!(token, Token::Unknown(_) | Token::Dynamic(_)))
    {
        let text = match token {
            Token::Unknown(flag) => flag.clone(),
            _ => String::from("a dynamic argument"),
        };
        return Err(format!(
            "{} {text} is not on the read-only list",
            program.name
        ));
    }
    let Some(index) = index else {
        if program.required_any_flag.is_empty() {
            return Err(format!("{} needs a read subcommand", program.name));
        }
        return limits(
            program,
            |wanted| wanted.iter().any(|flag| options::has(&tokens, flag)),
            &[],
        );
    };
    let name = &args[index];
    if name.dynamic || name.split {
        return Err(format!("{} has a dynamic argument", program.name));
    }
    match find(&program.subcommands, &name.text, dialect != Dialect::Posix) {
        Some(sub) => admits(dialect, sub, &args[index + 1..]),
        None => Err(format!(
            "{} {} is not on the read-only list",
            program.name, name.text
        )),
    }
}

pub(super) fn admits(dialect: Dialect, program: &Program, args: &[Word]) -> Result<(), String> {
    if !program.subcommands.is_empty() {
        return admits_subcommand(dialect, program, args);
    }
    match dialect {
        Dialect::Posix => admits_listed(program, args),
        Dialect::PowerShell | Dialect::Cmd => admits_by_flags(dialect, program, args),
    }
}

fn find<'a>(entries: &'a [Program], name: &str, insensitive: bool) -> Option<&'a Program> {
    let same = |left: &str, right: &str| {
        if insensitive {
            left.eq_ignore_ascii_case(right)
        } else {
            left == right
        }
    };
    entries.iter().find(|entry| {
        same(&entry.name, name)
            || entry.aliases.iter().any(|alias| same(alias, name))
            || entry
                .name
                .strip_suffix('*')
                .is_some_and(|prefix| name.to_lowercase().starts_with(&prefix.to_lowercase()))
    })
}

fn git(args: &[Word]) -> Result<(), String> {
    let Some(list) = allow_list() else {
        return Err(String::from("the read-only list is unavailable"));
    };
    let git = &list.shell.git;
    let Some((tokens, subcommand)) = listed_tokens(&git.global_options, args, true) else {
        return Err(String::from("the git option list is unavailable"));
    };
    for token in &tokens {
        match token {
            Token::Flag { names, .. } => {
                if let Some(name) = names
                    .iter()
                    .find(|name| git.refused_global_flags.contains(name))
                {
                    return Err(format!("git {name} is refused"));
                }
            }
            Token::Unknown(flag) => return Err(format!("git {flag} is not on the read-only list")),
            Token::Dynamic(_) | Token::Operand(_) => {
                return Err(String::from("git has a dynamic argument"));
            }
        }
    }
    let Some(index) = subcommand else {
        return Ok(());
    };
    let name = &args[index];
    if name.dynamic || name.split {
        return Err(String::from("git has a dynamic argument"));
    }
    match find(&git.subcommands, &name.text, false) {
        Some(program) => admits(Dialect::Posix, program, &args[index + 1..]),
        None => Err(format!("git {} is not on the read-only list", name.text)),
    }
}

fn entries(dialect: Dialect) -> Option<&'static [Program]> {
    let list = allow_list()?;
    Some(match dialect {
        Dialect::Posix => &list.shell.posix,
        Dialect::PowerShell => &list.shell.powershell.cmdlets,
        Dialect::Cmd => &list.shell.cmd,
    })
}

pub(super) fn check(dialect: Dialect, words: &[Word], analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    if first.dynamic {
        analysis.refuse_read_only("dynamic program name");
        return;
    }
    if is_path_like(&first.text) {
        analysis.refuse_read_only(format!("path-like program {}", first.text));
        return;
    }
    let name = match dialect {
        Dialect::Posix => first.text.clone(),
        Dialect::PowerShell | Dialect::Cmd => program_name(&first.text),
    };
    let args = &words[1..];
    let verdict = if name.eq_ignore_ascii_case("git") || program_name(&name) == "git" {
        git(args)
    } else {
        match entries(dialect).and_then(|list| find(list, &name, dialect != Dialect::Posix)) {
            Some(program) => admits(dialect, program, args),
            None => Err(format!("{name} is not on the read-only list")),
        }
    };
    if let Err(reason) = verdict {
        analysis.refuse_read_only(reason);
    }
}

pub(super) fn string_method_allowed(method: &str) -> bool {
    allow_list().is_some_and(|list| {
        list.shell
            .powershell
            .string_methods
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(method))
    })
}

pub(super) fn powershell_code(code: &str, analysis: &mut Analysis) {
    use std::sync::OnceLock;
    static METHOD: OnceLock<Option<regex::Regex>> = OnceLock::new();
    if code.contains("::") {
        analysis.refuse_read_only("static .NET call");
    }
    let Some(method) = METHOD
        .get_or_init(|| regex::Regex::new(r"\.([A-Za-z_][A-Za-z0-9_]*)\s*\(").ok())
        .as_ref()
    else {
        analysis.refuse_read_only("method check unavailable");
        return;
    };
    for found in method.captures_iter(code) {
        let name = found.get(1).map(|name| name.as_str()).unwrap_or_default();
        if !string_method_allowed(name) {
            analysis.refuse_read_only(format!("method {name}"));
        }
    }
}

pub(super) fn tool_allowed(name: &str, network_blocked: bool) -> bool {
    tool_allowed_with(crate::tool_seam::hooks(), name, network_blocked)
}

pub(super) fn tool_allowed_with(
    hooks: &dyn crate::tool_seam::ExtensionToolHooks,
    name: &str,
    network_blocked: bool,
) -> bool {
    if crate::tool_seam::read_only_with(hooks, name) {
        return true;
    }
    let Some(list) = allow_list() else {
        return false;
    };
    list.tools.allowed.iter().any(|tool| tool == name)
        || (!network_blocked
            && list
                .tools
                .allowed_unless_no_network
                .iter()
                .any(|tool| tool == name))
}
