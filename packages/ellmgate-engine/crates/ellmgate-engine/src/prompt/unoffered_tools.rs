use std::collections::HashSet;

use serde_json::Value;

const MAX_NAME_CHARS: usize = 128;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct OfferedTools {
    names: HashSet<String>,
}

impl OfferedTools {
    pub(crate) fn of(tool_defs: &[Value]) -> Self {
        Self {
            names: tool_defs
                .iter()
                .map(|definition| super::turn::tool_name(definition).to_string())
                .collect(),
        }
    }

    pub(crate) fn for_session(directory: &str, session_id: &str, agent: &str) -> Self {
        let tools = crate::turn_tools::session_turn_tools(
            &crate::turn_tools::ToolRequest {
                directory,
                session_id,
                agent,
            },
            &crate::mcp_client::snapshot(),
            crate::agent_controls::host_client(),
        );
        Self::of(&tools.tool_defs)
    }

    pub(crate) fn refusal(
        &self,
        directory: &str,
        session_id: &str,
        name: &str,
    ) -> Option<anyhow::Error> {
        let shown = bounded(name);
        if let Some(delegator) = crate::delegation::withheld_by(directory, session_id, name) {
            let message = crate::delegation::withheld_message(&shown, &delegator);
            return Some(crate::delegation::refuse(
                directory, session_id, &shown, message,
            ));
        }
        (!self.names.contains(name)).then(|| {
            let message = unoffered_message(&shown);
            crate::delegation::refuse(directory, session_id, &shown, message)
        })
    }
}

fn bounded(name: &str) -> String {
    name.chars().take(MAX_NAME_CHARS).collect()
}

pub(crate) fn unoffered_message(name: &str) -> String {
    format!(
        "The tool {name} is not offered in this turn, so it was not run. Use only the tools this turn lists."
    )
}
