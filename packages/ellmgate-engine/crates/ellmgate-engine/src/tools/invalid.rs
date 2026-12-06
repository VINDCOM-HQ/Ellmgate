use serde_json::Value;

use super::{ToolContext, ToolResult};

pub const DESCRIPTION: &str = "Internal placeholder; never call this tool";

pub fn execute(args: &Value, _ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let error = args.get("error").and_then(Value::as_str).unwrap_or("");
    Ok(ToolResult {
        title: String::from("Invalid Tool"),
        output: format!("The arguments provided to the tool are invalid: {error}"),
        metadata: None,
    })
}
