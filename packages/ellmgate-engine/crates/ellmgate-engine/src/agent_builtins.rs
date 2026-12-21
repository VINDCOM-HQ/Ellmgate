use serde_json::{Map, Value, json};

use crate::permission::{self, PermVal};

const PROMPT_COMPACTION: &str = include_str!("../assets/prompts/agent/compaction.txt");
const PROMPT_TITLE: &str = include_str!("../assets/prompts/agent/title.txt");
const PROMPT_SUMMARY: &str = include_str!("../assets/prompts/agent/summary.txt");

const TEST_FILE_GLOBS: [&str; 14] = [
    "*.test.*",
    "*.spec.*",
    "*_test.*",
    "*_tests.rs",
    "test_*.py",
    "*/test_*.py",
    "tests/*",
    "*/tests/*",
    "test/*",
    "*/test/*",
    "__tests__/*",
    "*/__tests__/*",
    "e2e/*",
    "*/e2e/*",
];
const DOCUMENTATION_GLOBS: [&str; 4] = ["*.md", "*.mdx", "docs/*", "*/docs/*"];

pub(crate) struct Context<'a> {
    pub(crate) defaults: &'a [Value],
    pub(crate) user: &'a [Value],
    pub(crate) worktree: &'a str,
}

struct Spec<'a> {
    name: &'a str,
    rules: Vec<(&'a str, PermVal)>,
    read_only: bool,
}

fn action(pattern: &str, action: &str) -> (String, String) {
    (pattern.to_string(), action.to_string())
}

fn data_glob(sub: &str) -> String {
    crate::storage::data_dir()
        .join(sub)
        .join("*")
        .to_string_lossy()
        .replace('\\', "/")
}

fn relative_data_glob(worktree: &str, sub: &str) -> String {
    let target = crate::storage::data_dir().join(sub).join("*.md");
    pathdiff::diff_paths(&target, worktree)
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

fn obj(pairs: Vec<(&str, Value)>) -> Value {
    Value::Object(
        pairs
            .into_iter()
            .map(|(key, value)| (key.to_string(), value))
            .collect(),
    )
}

pub(crate) fn perm(defaults: &[Value], specific: Vec<Value>, user: &[Value]) -> Value {
    let has_built_in_deny = specific
        .iter()
        .any(|rule| rule.get("action").and_then(Value::as_str) == Some("deny"));
    let authoritative_tail = if has_built_in_deny {
        specific.clone()
    } else {
        Vec::new()
    };
    let merged = permission::merge(vec![
        defaults.to_vec(),
        specific,
        user.to_vec(),
        authoritative_tail,
    ]);
    Value::Array(permission::ensure_truncate_allowed(merged))
}

fn allow_only(patterns: &[String]) -> PermVal {
    PermVal::Patterns(
        std::iter::once(action("*", "deny"))
            .chain(patterns.iter().map(|pattern| action(pattern, "allow")))
            .collect(),
    )
}

fn owned(globs: &[&str]) -> Vec<String> {
    globs.iter().map(|glob| glob.to_string()).collect()
}

fn mode_files(ctx: &Context<'_>, sub: &str) -> Vec<(&'static str, PermVal)> {
    vec![
        (
            "external_directory",
            PermVal::Patterns(vec![(data_glob(sub), String::from("allow"))]),
        ),
        (
            "edit",
            allow_only(&[
                format!(".ellmgate/{sub}/*.md"),
                relative_data_glob(ctx.worktree, sub),
            ]),
        ),
    ]
}

fn plan_like(ctx: &Context<'_>, exit: &'static str, sub: &str) -> Vec<(&'static str, PermVal)> {
    let mut rules = vec![
        ("question", PermVal::Action("allow")),
        (exit, PermVal::Action("allow")),
    ];
    rules.extend(mode_files(ctx, sub));
    rules
}

fn build_rules() -> Vec<(&'static str, PermVal)> {
    vec![
        ("question", PermVal::Action("allow")),
        ("plan_enter", PermVal::Action("allow")),
        ("spec_enter", PermVal::Action("allow")),
        ("harness_enter", PermVal::Action("allow")),
    ]
}

fn orchestrator_rules() -> Vec<(&'static str, PermVal)> {
    vec![
        ("question", PermVal::Action("allow")),
        ("plan_enter", PermVal::Action("allow")),
        ("edit", PermVal::Action("deny")),
    ]
}

fn harness_rules(ctx: &Context<'_>) -> Vec<(&'static str, PermVal)> {
    let mut rules = vec![
        ("question", PermVal::Action("allow")),
        ("harness_exit", PermVal::Action("allow")),
        ("task", PermVal::Action("allow")),
    ];
    rules.extend(mode_files(ctx, "harness"));
    rules
}

fn explore_rules() -> Vec<(&'static str, PermVal)> {
    crate::agent::with_extension_allows(vec![
        ("*", PermVal::Action("deny")),
        ("grep", PermVal::Action("allow")),
        (crate::repository_index::NAME, PermVal::Action("allow")),
        ("glob", PermVal::Action("allow")),
        ("list", PermVal::Action("allow")),
        ("bash", PermVal::Action("allow")),
        ("webfetch", PermVal::Action("allow")),
        ("websearch", PermVal::Action("allow")),
        ("read", PermVal::Action("allow")),
        (
            "external_directory",
            PermVal::Patterns(vec![(permission::truncate_glob(), String::from("allow"))]),
        ),
    ])
}

fn reviewer_rules(offline: bool) -> Vec<(&'static str, PermVal)> {
    let mut rules = vec![
        ("edit", PermVal::Action("deny")),
        ("remember", PermVal::Action("deny")),
    ];
    if offline {
        rules.push(("webfetch", PermVal::Action("deny")));
        rules.push(("websearch", PermVal::Action("deny")));
    }
    rules
}

fn writer_rules(globs: &[&str]) -> Vec<(&'static str, PermVal)> {
    vec![("edit", allow_only(&owned(globs)))]
}

fn native_specs(ctx: &Context<'_>) -> Vec<Spec<'static>> {
    let spec = |name, rules, read_only| Spec {
        name,
        rules,
        read_only,
    };
    vec![
        spec("build", build_rules(), false),
        spec("plan", plan_like(ctx, "plan_exit", "plans"), true),
        spec("spec", plan_like(ctx, "spec_exit", "specs"), true),
        spec("harness", harness_rules(ctx), false),
        spec(
            "general",
            vec![
                ("todoread", PermVal::Action("deny")),
                ("todowrite", PermVal::Action("deny")),
            ],
            false,
        ),
        spec("explore", explore_rules(), true),
        spec("orchestrator", orchestrator_rules(), false),
        spec("security-review", reviewer_rules(true), true),
        spec("code-review", reviewer_rules(false), true),
        spec("test-writer", writer_rules(&TEST_FILE_GLOBS), false),
        spec("documentation", writer_rules(&DOCUMENTATION_GLOBS), true),
    ]
}

fn native(ctx: &Context<'_>, spec: Spec<'_>) -> Option<Value> {
    let content = crate::harness::builtin::agent(spec.name)?;
    let specific: Vec<Value> = permission::from_config(spec.rules)
        .into_iter()
        .chain(crate::harness::rules::builtin_rules(spec.name, &[]))
        .collect();
    let mut pairs = vec![
        ("name", json!(spec.name)),
        ("description", json!(content.description)),
        ("prompt", json!(content.instructions)),
        ("options", json!({})),
        ("permission", perm(ctx.defaults, specific, ctx.user)),
        ("mode", json!(content.mode.as_str())),
        ("native", json!(true)),
    ];
    if spec.read_only {
        pairs.push(("readOnlyDelegation", json!(true)));
    }
    Some(obj(pairs))
}

fn hidden(ctx: &Context<'_>, name: &str, prompt: &str, extra: Vec<(&str, Value)>) -> Value {
    let mut pairs = vec![
        ("name", json!(name)),
        ("mode", json!("primary")),
        ("native", json!(true)),
        ("hidden", json!(true)),
        ("prompt", json!(prompt)),
        (
            "permission",
            perm(
                ctx.defaults,
                permission::from_config(vec![("*", PermVal::Action("deny"))]),
                ctx.user,
            ),
        ),
        ("options", json!({})),
    ];
    pairs.extend(extra);
    obj(pairs)
}

fn hidden_agents(ctx: &Context<'_>) -> [Value; 3] {
    [
        hidden(ctx, "compaction", PROMPT_COMPACTION, Vec::new()),
        hidden(
            ctx,
            "title",
            PROMPT_TITLE,
            vec![("temperature", json!(0.5))],
        ),
        hidden(ctx, "summary", PROMPT_SUMMARY, Vec::new()),
    ]
}

pub(crate) fn agents(ctx: &Context<'_>) -> Map<String, Value> {
    native_specs(ctx)
        .into_iter()
        .filter_map(|spec| native(ctx, spec))
        .chain(hidden_agents(ctx))
        .filter_map(|entry| {
            let name = entry.get("name").and_then(Value::as_str)?.to_string();
            Some((name, entry))
        })
        .collect()
}

#[cfg(test)]
#[path = "agent_builtins_tests.rs"]
mod tests;
