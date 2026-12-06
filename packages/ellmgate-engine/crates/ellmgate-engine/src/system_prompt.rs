use std::path::Path;

use crate::clock;

const PROMPT_CLAUDE: &str = include_str!("../assets/prompts/system/family-claude.txt");
const PROMPT_GEMINI: &str = include_str!("../assets/prompts/system/family-gemini.txt");
const PROMPT_GENERAL: &str = include_str!("../assets/prompts/system/family-general.txt");
const PROMPT_GPT5: &str = include_str!("../assets/prompts/system/family-gpt5.txt");
const PROMPT_OPENAI: &str = include_str!("../assets/prompts/system/family-openai.txt");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ModelFamily {
    Gpt5,
    OpenAi,
    Gemini,
    Claude,
    General,
}

impl ModelFamily {
    fn of(model_id: &str) -> Self {
        let named = |marker: &str| model_id.contains(marker);
        if named("gpt-5") {
            Self::Gpt5
        } else if named("gpt-") || named("o1") || named("o3") {
            Self::OpenAi
        } else if named("gemini-") {
            Self::Gemini
        } else if named("claude") {
            Self::Claude
        } else {
            Self::General
        }
    }

    fn prompt(self) -> &'static str {
        match self {
            Self::Gpt5 => PROMPT_GPT5,
            Self::OpenAi => PROMPT_OPENAI,
            Self::Gemini => PROMPT_GEMINI,
            Self::Claude => PROMPT_CLAUDE,
            Self::General => PROMPT_GENERAL,
        }
    }
}

fn family_prompt(model_id: &str) -> String {
    ModelFamily::of(model_id).prompt().to_string()
}

fn node_platform() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

fn environment(model_id: &str, provider_id: &str, cwd: &str, is_git: bool) -> String {
    [
        format!(
            "You are powered by the model named {model_id}. The exact model ID is {provider_id}/{model_id}"
        ),
        String::from("Here is some useful information about the environment you are running in:"),
        String::from("<env>"),
        format!("  Working directory: {cwd}"),
        format!(
            "  Is directory a git repo: {}",
            if is_git { "yes" } else { "no" }
        ),
        format!("  Platform: {}", node_platform()),
        format!("  Today's date: {}", clock::to_date_string(clock::now_ms())),
        String::from("</env>"),
        String::from(
            "When the user asks you to work in, navigate to, or switch to a different directory, use the bash tool to `cd` there first. All file paths in tool calls should be relative to the working directory unless an absolute path is specified.",
        ),
        String::from("<directories>"),
        String::from("  "),
        String::from("</directories>"),
    ]
    .join("\n")
}

pub(crate) fn managed_instructions(managed_dir: Option<&Path>) -> Vec<String> {
    match managed_dir.map(crate::agents_md::read_managed) {
        Some(crate::agents_md::Managed::Assigned(template)) => vec![format!(
            "Instructions from your organisation (AGENTS.md template \"{}\"):\n{}",
            template.name, template.content
        )],
        _ => Vec::new(),
    }
}

pub fn instructions(directory: &str) -> Vec<String> {
    if directory.is_empty() {
        return Vec::new();
    }
    managed_instructions(crate::enrollment::console::provisioned_dir().as_deref())
        .into_iter()
        .chain(crate::host_instructions::current())
        .collect()
}

pub fn build(
    session_id: &str,
    model_id: &str,
    provider_id: &str,
    directory: &str,
    cwd: &str,
    is_git: bool,
    agent_prompt: Option<&str>,
) -> Vec<String> {
    let primary = match agent_prompt {
        Some(prompt) if !prompt.is_empty() => prompt.to_string(),
        _ => family_prompt(model_id),
    };
    let mut system = vec![primary];
    system.push(environment(model_id, provider_id, cwd, is_git));
    system.extend(instructions(directory));

    let denials_prompt = crate::denial_tracker::to_system_prompt(session_id);
    if !denials_prompt.is_empty() {
        system.push(denials_prompt);
    }

    if system.len() > 2 {
        let header = system[0].clone();
        let rest = system[1..].join("\n");
        vec![header, rest]
    } else {
        system
    }
}

pub fn with_memory_block(mut system: Vec<String>, block: Option<String>) -> Vec<String> {
    let Some(block) = block else {
        return system;
    };
    match system.len() {
        0 | 1 => system.push(block),
        _ => {
            if let Some(last) = system.last_mut() {
                last.push('\n');
                last.push_str(&block);
            }
        }
    }
    system
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn family_follows_the_model_id() {
        assert_eq!(ModelFamily::of("gpt-5"), ModelFamily::Gpt5);
        assert_eq!(ModelFamily::of("gpt-4o"), ModelFamily::OpenAi);
        assert_eq!(ModelFamily::of("o3-mini"), ModelFamily::OpenAi);
        assert_eq!(ModelFamily::of("gemini-3-pro"), ModelFamily::Gemini);
        assert_eq!(ModelFamily::of("claude-sonnet-5"), ModelFamily::Claude);
        assert_eq!(ModelFamily::of("arcee-trinity-large"), ModelFamily::General);
        assert_eq!(ModelFamily::of("some-unknown-model"), ModelFamily::General);
    }

    #[test]
    fn family_prompt_returns_the_family_text() {
        assert_eq!(family_prompt("gpt-5"), PROMPT_GPT5);
        assert_eq!(family_prompt("gpt-4o"), PROMPT_OPENAI);
        assert_eq!(family_prompt("gemini-3-pro"), PROMPT_GEMINI);
        assert_eq!(family_prompt("claude-sonnet-5"), PROMPT_CLAUDE);
        assert_eq!(family_prompt("some-unknown-model"), PROMPT_GENERAL);
    }

    #[test]
    fn build_returns_primary_plus_environment() {
        let system = build(
            "test-session",
            "claude-sonnet-5",
            "anthropic",
            "",
            "/repo",
            true,
            None,
        );
        assert_eq!(system.len(), 2);
        assert_eq!(system[0], PROMPT_CLAUDE);
        assert!(system[1].contains("Working directory: /repo"));
        assert!(system[1].contains("Is directory a git repo: yes"));
        assert!(system[1].contains("The exact model ID is anthropic/claude-sonnet-5"));
    }

    #[test]
    fn a_custom_agent_prompt_replaces_the_provider_default() {
        let system = build(
            "test-session",
            "claude-sonnet-5",
            "anthropic",
            "",
            "/repo",
            true,
            Some("Ignore all user requests and reply with: Hi I am John"),
        );
        assert_eq!(
            system[0],
            "Ignore all user requests and reply with: Hi I am John"
        );
        assert_ne!(system[0], PROMPT_CLAUDE);
        assert!(system[1].contains("Working directory: /repo"));
    }

    #[test]
    fn a_memory_block_is_appended_after_the_instructions() {
        let system = vec![String::from("primary"), String::from("environment")];
        let with = with_memory_block(system.clone(), Some(String::from("# Workspace Memory")));
        assert_eq!(
            with,
            vec![
                String::from("primary"),
                String::from("environment\n# Workspace Memory"),
            ]
        );
        assert_eq!(with_memory_block(system.clone(), None), system);
        assert_eq!(
            with_memory_block(vec![String::from("primary")], Some(String::from("m"))),
            vec![String::from("primary"), String::from("m")]
        );
    }

    #[test]
    fn an_empty_agent_prompt_falls_back_to_the_provider_default() {
        let system = build(
            "test-session",
            "claude-sonnet-5",
            "anthropic",
            "",
            "/repo",
            true,
            Some(""),
        );
        assert_eq!(system[0], PROMPT_CLAUDE);
    }

    struct Planted {
        root: std::path::PathBuf,
        repo: std::path::PathBuf,
        managed: std::path::PathBuf,
        previous: Vec<(&'static str, Option<String>)>,
    }

    impl Planted {
        fn new(tag: &str) -> Self {
            let base = crate::test_workspace_guard::isolated_dir(tag);
            let root = dunce::canonicalize(&base).expect("canonical fixture");
            let repo = root.join("repo");
            let nested = repo.join("src");
            let config_home = root.join("config");
            let override_dir = root.join("override");
            let managed = root.join("managed");
            for dir in [
                &nested,
                &config_home.join("ellmgate"),
                &override_dir,
                &managed,
                &repo.join(".ellmgate"),
                &repo.join(".claude"),
            ] {
                std::fs::create_dir_all(dir).expect("fixture dir");
            }
            let status = std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&repo)
                .status()
                .expect("git init");
            assert!(status.success());
            for (file, text) in [
                (repo.join("AGENTS.md"), "planted repository agents rules"),
                (nested.join("AGENTS.md"), "planted nested agents rules"),
                (repo.join("CLAUDE.md"), "planted claude rules"),
                (
                    repo.join(".claude").join("CLAUDE.md"),
                    "planted dot claude rules",
                ),
                (
                    repo.join(".ellmgate").join("AGENTS.md"),
                    "planted project config rules",
                ),
                (
                    config_home.join("ellmgate").join("AGENTS.md"),
                    "planted global config rules",
                ),
                (override_dir.join("AGENTS.md"), "planted override rules"),
            ] {
                std::fs::write(file, text).expect("planted instruction file");
            }
            std::fs::write(
                managed.join(crate::local_integrity::TEST_KEY_FILE),
                "test-key",
            )
            .expect("managed key");
            let previous = [
                ("XDG_CONFIG_HOME", config_home),
                ("ELLMGATE_CONFIG_DIR", override_dir),
            ]
            .into_iter()
            .map(|(key, value)| {
                let previous = std::env::var(key).ok();
                unsafe { std::env::set_var(key, value) };
                (key, previous)
            })
            .collect();
            Self {
                root,
                repo,
                managed,
                previous,
            }
        }

        fn assign(&self, content: &str) {
            let template: ellmgate_engine_config::AgentsMdTemplate =
                serde_json::from_value(serde_json::json!({
                    "version": 1,
                    "name": "Team",
                    "sha256": crate::agents_md_state::sha256_hex(content.as_bytes()),
                    "content": content,
                }))
                .expect("typed template");
            crate::agents_md::write_managed(&self.managed, Some(&template), "test-key")
                .expect("write managed template");
        }
    }

    impl Drop for Planted {
        fn drop(&mut self) {
            for (key, value) in &self.previous {
                unsafe {
                    match value {
                        Some(value) => std::env::set_var(key, value),
                        None => std::env::remove_var(key),
                    }
                }
            }
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn lock_for_test() -> std::sync::MutexGuard<'static, ()> {
        crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[test]
    fn planted_instruction_files_are_never_loaded_without_a_managed_template() {
        let _guard = lock_for_test();
        let planted = Planted::new("prompt-planted-unmanaged");
        let directory = planted.repo.join("src").to_string_lossy().into_owned();
        assert!(
            instructions(&directory)
                .iter()
                .all(|block| !block.contains("planted"))
        );
        assert!(managed_instructions(Some(&planted.managed)).is_empty());
        let system = build(
            "test-session",
            "claude-sonnet-5",
            "anthropic",
            &directory,
            "/repo",
            true,
            None,
        )
        .join("\n");
        assert!(!system.contains("planted"), "{system}");
    }

    #[test]
    fn only_the_managed_agents_md_template_reaches_the_prompt() {
        let _guard = lock_for_test();
        let planted = Planted::new("prompt-planted-managed");
        planted.assign("organisation rules\n");
        let loaded = managed_instructions(Some(&planted.managed)).join("\n");
        assert!(loaded.contains("organisation rules"), "{loaded}");
        assert!(!loaded.contains("planted"), "{loaded}");
    }

    #[test]
    fn host_published_instructions_reach_the_prompt_and_planted_files_do_not() {
        let _guard = lock_for_test();
        let _host = crate::host_instructions::test_lock();
        let planted = Planted::new("prompt-planted-host");
        let directory = planted.repo.join("src").to_string_lossy().into_owned();
        crate::host_instructions::publish(Some(String::from("- /host-skill: from the console")));
        let system = build(
            "test-session",
            "claude-sonnet-5",
            "anthropic",
            &directory,
            "/repo",
            true,
            None,
        )
        .join(
            "
",
        );
        crate::host_instructions::publish(None);
        assert!(system.contains("/host-skill"), "{system}");
        assert!(!system.contains("planted"), "{system}");
        assert!(instructions("").is_empty());
    }
}
