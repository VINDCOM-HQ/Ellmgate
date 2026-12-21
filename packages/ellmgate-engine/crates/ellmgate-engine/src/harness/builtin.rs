use std::sync::{Arc, OnceLock};

use ellmgate_engine_config::HarnessDefinition;
use serde::Deserialize;

use super::Harness;

const SOURCES: [(&str, &str); 11] = [
    (
        "build",
        include_str!("../../assets/harness/builtin/build.json"),
    ),
    (
        "plan",
        include_str!("../../assets/harness/builtin/plan.json"),
    ),
    (
        "spec",
        include_str!("../../assets/harness/builtin/spec.json"),
    ),
    (
        "harness",
        include_str!("../../assets/harness/builtin/harness.json"),
    ),
    (
        "general",
        include_str!("../../assets/harness/builtin/general.json"),
    ),
    (
        "explore",
        include_str!("../../assets/harness/builtin/explore.json"),
    ),
    (
        "orchestrator",
        include_str!("../../assets/harness/builtin/orchestrator.json"),
    ),
    (
        "security-review",
        include_str!("../../assets/harness/builtin/security-review.json"),
    ),
    (
        "code-review",
        include_str!("../../assets/harness/builtin/code-review.json"),
    ),
    (
        "test-writer",
        include_str!("../../assets/harness/builtin/test-writer.json"),
    ),
    (
        "documentation",
        include_str!("../../assets/harness/builtin/documentation.json"),
    ),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum BuiltinMode {
    Primary,
    Subagent,
}

impl BuiltinMode {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Primary => "primary",
            Self::Subagent => "subagent",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BuiltinFile {
    pub(crate) name: String,
    pub(crate) mode: BuiltinMode,
    pub(crate) description: String,
    pub(crate) instructions: String,
    pub(crate) harness: HarnessDefinition,
}

#[derive(Debug)]
pub(crate) struct BuiltinAgent {
    pub(crate) name: &'static str,
    pub(crate) mode: BuiltinMode,
    pub(crate) description: String,
    pub(crate) instructions: String,
    pub(crate) harness: Arc<Harness>,
}

pub(crate) fn parse(source: &str) -> Result<BuiltinFile, serde_json::Error> {
    serde_json::from_str(source)
}

fn loaded(name: &'static str, source: &str) -> BuiltinAgent {
    match parse(source).ok().filter(|file| file.name == name) {
        Some(file) => BuiltinAgent {
            name,
            mode: file.mode,
            description: file.description,
            instructions: file.instructions,
            harness: Arc::new(Harness::built_in(file.harness)),
        },
        None => unreadable(name),
    }
}

fn unreadable(name: &'static str) -> BuiltinAgent {
    tracing::error!(
        event = "harness.builtin_unreadable",
        agent = name,
        "a built-in harness could not be read; the agent is offered only the question tool"
    );
    BuiltinAgent {
        name,
        mode: BuiltinMode::Subagent,
        description: String::new(),
        instructions: String::new(),
        harness: Arc::new(Harness::closed()),
    }
}

pub(crate) fn agents() -> &'static [BuiltinAgent] {
    static AGENTS: OnceLock<Vec<BuiltinAgent>> = OnceLock::new();
    AGENTS.get_or_init(|| {
        SOURCES
            .iter()
            .map(|(name, source)| loaded(name, source))
            .collect()
    })
}

pub(crate) fn agent(name: &str) -> Option<&'static BuiltinAgent> {
    agents().iter().find(|agent| agent.name == name)
}

#[cfg(test)]
pub(crate) fn names() -> impl Iterator<Item = &'static str> {
    SOURCES.iter().map(|(name, _)| *name)
}

#[cfg(test)]
pub(crate) fn sources() -> &'static [(&'static str, &'static str)] {
    &SOURCES
}
