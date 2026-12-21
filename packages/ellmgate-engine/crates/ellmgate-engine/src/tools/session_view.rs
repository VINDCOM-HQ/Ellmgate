use anyhow::{Result, bail, ensure};
use serde_json::{Value, json};

use super::ToolResult;

pub(crate) const NAME: &str = "session_view";

pub(crate) fn definition() -> Value {
    json!({
        "type": "function",
        "function": {
            "name": NAME,
            "description": "Offer a Desktop session tool. With browser, suggest a website URL or request a screenshot or page details for the site already open. The user must open sites and share captured content in the chat.",
            "parameters": {
                "type": "object",
                "properties": {
                    "view": { "type": "string", "enum": ["terminal", "browser"] },
                    "url": {
                        "type": "string",
                        "description": "For browser navigation only. Use an HTTP or HTTPS website address or a local development address with an explicit port."
                    },
                    "action": {
                        "type": "string",
                        "enum": ["capture", "inspect"],
                        "description": "For browser only, without url. Ask the user to add a viewport screenshot or read-only page details to the current chat."
                    }
                },
                "required": ["view"],
                "additionalProperties": false
            }
        }
    })
}

fn project_preview(raw: &str) -> bool {
    let Some((scheme, remainder)) = raw.split_once("://") else {
        return false;
    };
    let authority = remainder.split(['/', '?', '#']).next().unwrap_or_default();

    if raw.len() > 2048
        || raw
            .bytes()
            .any(|byte| byte.is_ascii_control() || byte == b'\\')
        || !matches!(scheme, "http" | "https")
        || authority.is_empty()
        || authority.contains('@')
    {
        return false;
    }
    reqwest::Url::parse(raw).is_ok_and(|url| {
        url.port_or_known_default().is_some_and(|port| port != 0)
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

pub(super) fn execute(args: &Value) -> Result<ToolResult> {
    let object = args
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected a view request"))?;
    ensure!(
        object
            .keys()
            .all(|key| matches!(key.as_str(), "view" | "url" | "action")),
        "Unexpected view option"
    );
    let (title, output) = match object.get("view").and_then(Value::as_str) {
        Some("terminal") if !object.contains_key("url") && !object.contains_key("action") => (
            "Terminal",
            "Offered the project terminal. The user starts and controls the shell.",
        ),

        Some("browser") if object.contains_key("action") && !object.contains_key("url") => (
            "Browser",
            match object.get("action").and_then(Value::as_str) {
                Some("capture") => {
                    "Requested a screenshot of the browser viewport. The user can attach it and send a message."
                }
                Some("inspect") => {
                    "Requested page text and diagnostics. The user can review them and send a message."
                }
                _ => bail!("Choose capture or inspect."),
            },
        ),
        Some("browser") if !object.contains_key("action") => {
            let url = object
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or_default();
            ensure!(project_preview(url), "Use an HTTP or HTTPS address");
            (
                "Browser",
                "Suggested a browser address. The user must open the website.",
            )
        }
        _ => bail!("Select terminal or browser. Browser accepts either a URL or an action."),
    };
    Ok(ToolResult {
        title: title.to_string(),
        output: output.to_string(),
        metadata: None,
    })
}

#[cfg(test)]
#[path = "session_view_tests.rs"]
mod tests;
