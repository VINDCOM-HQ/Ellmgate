use serde_json::{Value, json};

use super::*;

struct EchoTool;

impl ExtensionToolHooks for EchoTool {
    fn run_tool(
        &self,
        name: &str,
        args: &Value,
        _ctx: &ToolContext,
    ) -> Option<anyhow::Result<ToolResult>> {
        (name == "echo").then(|| {
            Ok(ToolResult {
                title: name.to_string(),
                output: args.to_string(),
                metadata: None,
            })
        })
    }
}

fn ctx() -> ToolContext {
    ToolContext {
        session_id: "s".into(),
        message_id: "m".into(),
        worktree: ".".into(),
        cwd: ".".into(),
        directory: ".".into(),
    }
}

#[test]
fn the_community_hooks_execute_nothing_and_an_unknown_tool_is_an_error() {
    assert!(
        CommunityToolHooks
            .run_tool("enterprise_search", &json!({}), &ctx())
            .is_none()
    );
    let error = dispatch_with(&CommunityToolHooks, "enterprise_search", &json!({}), &ctx())
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert_eq!(
        error,
        "Tool not available in this engine: enterprise_search"
    );
}

#[test]
fn an_extension_executes_the_tools_it_owns_and_declines_the_rest() {
    let result = dispatch_with(&EchoTool, "echo", &json!({ "a": 1 }), &ctx()).expect("echo");
    assert_eq!(result.output, r#"{"a":1}"#);
    assert!(dispatch_with(&EchoTool, "other", &json!({}), &ctx()).is_err());
}

#[test]
fn an_uninstalled_process_uses_the_community_hooks() {
    assert!(hooks().run_tool("echo", &json!({}), &ctx()).is_none());
}

struct GuardedTool;

impl ExtensionToolHooks for GuardedTool {
    fn run_tool(
        &self,
        name: &str,
        _args: &Value,
        _ctx: &ToolContext,
    ) -> Option<anyhow::Result<ToolResult>> {
        (name == "guarded").then(|| {
            Ok(ToolResult {
                title: name.to_string(),
                output: String::new(),
                metadata: None,
            })
        })
    }

    fn permission_request(
        &self,
        name: &str,
        args: &Value,
        _ctx: &ToolContext,
    ) -> Option<ToolPermission> {
        (name == "guarded").then(|| {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or("*")
                .to_string();
            (name.to_string(), vec![query], vec![String::from("*")])
        })
    }
}

#[test]
fn an_extension_tool_asks_for_the_permission_its_hooks_name() {
    assert_eq!(
        permission_request_with(&GuardedTool, "guarded", &json!({ "query": "q" }), &ctx()),
        Some((
            String::from("guarded"),
            vec![String::from("q")],
            vec![String::from("*")]
        ))
    );
    assert!(permission_request_with(&GuardedTool, "other", &json!({}), &ctx()).is_none());
}

#[test]
fn the_community_hooks_and_a_hook_without_permissions_ask_for_none() {
    assert!(permission_request_with(&CommunityToolHooks, "guarded", &json!({}), &ctx()).is_none());
    assert!(permission_request_with(&EchoTool, "echo", &json!({}), &ctx()).is_none());
}

#[test]
fn the_engine_permission_check_falls_back_to_the_installed_extension_hooks() {
    assert!(crate::tools::permission_request("enterprise_search", &json!({}), &ctx()).is_none());
    let source = include_str!("tools/mod.rs");
    let body = source
        .split("pub fn permission_request(")
        .nth(1)
        .unwrap_or_default();
    assert!(
        body.contains(
            "crate::tool_seam::permission_request_with(crate::tool_seam::hooks(), other, args, ctx)"
        ),
        "{body}"
    );
}

struct ReadOnlyLookup;

impl ExtensionToolHooks for ReadOnlyLookup {
    fn run_tool(
        &self,
        _name: &str,
        _args: &Value,
        _ctx: &ToolContext,
    ) -> Option<anyhow::Result<ToolResult>> {
        None
    }

    fn read_only_tools(&self) -> &'static [&'static str] {
        &["lookup"]
    }

    fn kept_when_elevation_refused(&self) -> &'static [&'static str] {
        &["lookup"]
    }
}

#[test]
fn the_community_hooks_declare_no_read_only_or_kept_tool() {
    assert!(CommunityToolHooks.read_only_tools().is_empty());
    assert!(CommunityToolHooks.kept_when_elevation_refused().is_empty());
    assert!(!read_only_with(&CommunityToolHooks, "lookup"));
    assert!(!kept_when_elevation_refused_with(
        &CommunityToolHooks,
        "lookup"
    ));
    assert!(!read_only_with(hooks(), "lookup"));
}

#[test]
fn an_extension_declares_which_of_its_tools_only_read_and_stay_when_elevation_is_refused() {
    assert!(read_only_with(&ReadOnlyLookup, "lookup"));
    assert!(kept_when_elevation_refused_with(&ReadOnlyLookup, "lookup"));
    assert!(!read_only_with(&ReadOnlyLookup, "bash"));
    assert!(!kept_when_elevation_refused_with(&ReadOnlyLookup, "bash"));
    assert!(!read_only_with(&EchoTool, "echo"));
}

struct DefinedTool;

impl ExtensionToolHooks for DefinedTool {
    fn run_tool(
        &self,
        _name: &str,
        _args: &Value,
        _ctx: &ToolContext,
    ) -> Option<anyhow::Result<ToolResult>> {
        None
    }

    fn tool_definitions(&self, config: &Value) -> Vec<ExtensionToolDefinition> {
        if config.get("lookup").is_none() {
            return Vec::new();
        }
        vec![ExtensionToolDefinition {
            name: "extension_lookup",
            description: "Looks something up",
            parameters: json!({ "type": "object" }),
        }]
    }
}

#[test]
fn the_community_hooks_define_no_tool() {
    assert!(definitions_with(&CommunityToolHooks, &json!({ "lookup": {} })).is_empty());
    assert!(hooks().allowed_by_default().is_empty());
}

#[test]
fn an_extension_defines_its_tools_from_the_runtime_config() {
    assert!(definitions_with(&DefinedTool, &json!({})).is_empty());
    let defined = definitions_with(&DefinedTool, &json!({ "lookup": {} }));
    assert_eq!(defined.len(), 1);
    assert_eq!(
        defined[0].function(),
        json!({
            "type": "function",
            "function": {
                "name": "extension_lookup",
                "description": "Looks something up",
                "parameters": { "type": "object" },
            }
        })
    );
    assert_eq!(
        defined[0].catalog_entry(),
        json!({
            "id": "extension_lookup",
            "description": "Looks something up",
            "parameters": { "type": "object" },
        })
    );
}
