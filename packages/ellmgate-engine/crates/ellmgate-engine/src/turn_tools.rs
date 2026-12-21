use std::collections::HashSet;

use ellmgate_engine_config::ClientApp;
use serde_json::Value;

use crate::harness::{ToolOrigins, tool_name};
use crate::tools;

pub(crate) struct TurnTools {
    pub(crate) tool_defs: Vec<Value>,
    pub(crate) declarative_keys: HashSet<String>,
    pub(crate) mcp_keys: HashSet<String>,
}

fn reserved_tool(name: &str) -> bool {
    matches!(
        name,
        crate::repository_index::NAME | tools::session_view::NAME
    )
}

fn extension_names(directory: &str) -> Vec<String> {
    crate::tool_seam::definitions(&crate::config_get::config_get_internal(directory))
        .iter()
        .map(|definition| definition.name.to_string())
        .collect()
}

fn origins(
    directory: &str,
    inventory: &crate::mcp_client::Inventory,
    declarative_keys: &HashSet<String>,
) -> ToolOrigins {
    ToolOrigins::of_inventory(
        inventory,
        extension_names(directory)
            .into_iter()
            .chain(declarative_keys.iter().cloned()),
    )
}

pub(crate) fn current_origins(directory: &str) -> ToolOrigins {
    let declarative_keys: HashSet<String> = crate::declarative::plugins::keys(directory)
        .into_iter()
        .collect();
    origins(directory, &crate::mcp_client::snapshot(), &declarative_keys)
}

pub(crate) fn turn_tools(
    directory: &str,
    agent: &str,
    mcp_inventory: &crate::mcp_client::Inventory,
    client: Option<ClientApp>,
) -> TurnTools {
    let TurnTools {
        tool_defs,
        declarative_keys,
        mcp_keys,
    } = assembled_tools(directory, mcp_inventory, client);
    let tool_defs = match crate::harness::for_agent(agent) {
        Some(harness) => crate::harness::tools::narrow(
            Some(&harness.definition),
            tool_defs,
            &origins(directory, mcp_inventory, &declarative_keys),
        ),
        None => tool_defs,
    };
    let tool_defs = crate::tools::task_teammate::with_targets(directory, agent, tool_defs);
    TurnTools {
        tool_defs,
        declarative_keys,
        mcp_keys,
    }
}

pub(crate) struct ToolRequest<'a> {
    pub(crate) directory: &'a str,
    pub(crate) session_id: &'a str,
    pub(crate) agent: &'a str,
}

pub(crate) fn session_turn_tools(
    request: &ToolRequest<'_>,
    mcp_inventory: &crate::mcp_client::Inventory,
    client: Option<ClientApp>,
) -> TurnTools {
    let tools = turn_tools(request.directory, request.agent, mcp_inventory, client);
    TurnTools {
        tool_defs: crate::delegation::offered_to(
            request.directory,
            request.session_id,
            tools.tool_defs,
        ),
        ..tools
    }
}

pub(crate) fn names(tool_defs: &[Value]) -> HashSet<String> {
    tool_defs
        .iter()
        .map(|definition| tool_name(definition).to_string())
        .collect()
}

fn base_definitions(directory: &str, client: Option<ClientApp>) -> Vec<Value> {
    let mut tool_defs = tools::definitions();
    if client == Some(ClientApp::Desktop) {
        tool_defs.push(tools::session_view::definition());
    }
    if crate::repository_index::available(directory) {
        tool_defs.push(crate::repository_index::definition());
    }
    tool_defs.push(tools::question_tool::definition());
    tool_defs.extend(crate::mode_switch::definitions());
    tool_defs.extend(crate::tools::task_teammate::definitions(directory));
    tool_defs.extend(crate::tools::memory_tool::definitions(directory));
    tool_defs
}

fn external_definitions(
    directory: &str,
    mcp_inventory: &crate::mcp_client::Inventory,
) -> impl Iterator<Item = Value> {
    crate::tool_seam::definitions(&crate::config_get::config_get_internal(directory))
        .iter()
        .map(crate::tool_seam::ExtensionToolDefinition::function)
        .chain(crate::declarative::plugins::definitions(directory))
        .chain(mcp_inventory.definitions())
        .filter(|definition| !reserved_tool(tool_name(definition)))
        .collect::<Vec<Value>>()
        .into_iter()
}

fn without_refused(
    tool_defs: Vec<Value>,
    declarative_keys: &HashSet<String>,
    mcp_keys: &HashSet<String>,
) -> Vec<Value> {
    let elevated = crate::elevated_execution::assess();
    let controls = crate::capability::controls::active();
    tool_defs
        .into_iter()
        .filter(|definition| {
            let name = tool_name(definition);
            let mcp = mcp_keys.contains(name);
            crate::elevated_execution::offered(&elevated, name, mcp)
                && (controls.is_empty()
                    || controls.offers(name, mcp || declarative_keys.contains(name)))
        })
        .collect()
}

pub(crate) fn assembled_tools(
    directory: &str,
    mcp_inventory: &crate::mcp_client::Inventory,
    client: Option<ClientApp>,
) -> TurnTools {
    let mut tool_defs = base_definitions(directory, client);
    tool_defs.extend(external_definitions(directory, mcp_inventory));
    let tool_defs = crate::bot_seam::hooks().narrow_tools(tool_defs, &|name| {
        mcp_inventory
            .tool(name)
            .map(|tool| tool.server_name.clone())
    });
    let declarative_keys: HashSet<String> = crate::declarative::plugins::keys(directory)
        .into_iter()
        .filter(|name| !reserved_tool(name))
        .collect();
    let mcp_keys: HashSet<String> = mcp_inventory
        .keys()
        .into_iter()
        .filter(|name| !reserved_tool(name))
        .collect();
    let tool_defs = without_refused(tool_defs, &declarative_keys, &mcp_keys);
    TurnTools {
        tool_defs,
        declarative_keys,
        mcp_keys,
    }
}
