use serde_json::Value;

use ellmgate_engine_api::tool_metadata::CountMetadata;

use super::{ToolContext, ToolResult};
use crate::storage::Storage;

pub const DESCRIPTION: &str = include_str!("../../assets/tools/session-search.txt");

struct SearchResult {
    session_id: String,
    message_id: String,
    role: String,
    text: String,
    timestamp: u64,
}

fn find(
    storage: &Storage,
    workspace: &str,
    pattern: &str,
    limit: usize,
) -> anyhow::Result<Vec<SearchResult>> {
    let pattern = regex::RegexBuilder::new(pattern)
        .size_limit(1024 * 1024)
        .build()?;
    let repository = storage.repository()?;
    let mut results = Vec::new();
    for session in repository.sessions(workspace)? {
        let Some(session_id) = session.get("id").and_then(Value::as_str) else {
            continue;
        };
        for entry in repository.transcript(workspace, session_id)? {
            if results.len() >= limit {
                return Ok(results);
            }
            let message = entry.get("info").cloned().unwrap_or(Value::Null);
            let mut content = vec![serde_json::to_string(&message)?];
            for part in entry
                .get("parts")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                content.push(serde_json::to_string(part)?);
            }
            let text = content
                .into_iter()
                .filter(|text| pattern.is_match(text))
                .collect::<Vec<_>>()
                .join("\n");
            if text.is_empty() {
                continue;
            }
            results.push(SearchResult {
                session_id: session_id.to_owned(),
                message_id: message
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                role: message
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
                text,
                timestamp: message
                    .get("time")
                    .and_then(|time| time.get("created"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
            });
        }
    }
    Ok(results)
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let query = args.get("query").and_then(Value::as_str).unwrap_or("");
    let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(20);
    let limit = usize::try_from(limit).unwrap_or(20).clamp(1, 1000);
    let workspace = crate::store::workspace_of(&ctx.directory);
    let results = find(&Storage::resolve()?, &workspace, query, limit)?;

    if results.is_empty() {
        return Ok(ToolResult {
            title: format!("Search: \"{query}\" (no results)"),
            output: String::from("No matching messages found in past sessions."),
            metadata: Some(super::ToolMetadata::SessionSearch(CountMetadata {
                count: 0,
            })),
        });
    }

    let mut output = format!(
        "Found {} matching messages in past sessions:\n\n",
        results.len()
    );
    for result in &results {
        let date = crate::clock::iso8601_millis(result.timestamp);
        output.push_str(&format!(
            "--- Session: {} | Message: {} | Role: {} | Date: {} ---\n",
            result.session_id, result.message_id, result.role, date
        ));
        output.push_str(&result.text);
        output.push_str("\n\n");
    }

    Ok(ToolResult {
        title: format!("Search: \"{query}\" ({} results)", results.len()),
        output,
        metadata: Some(super::ToolMetadata::SessionSearch(CountMetadata {
            count: results.len() as u64,
        })),
    })
}

#[cfg(test)]
mod tests {
    use ellmgate_engine_store::SessionOrigin;
    use serde_json::json;

    use super::*;

    #[test]
    fn searches_decrypted_message_parts_of_one_workspace_without_plaintext_index() {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-encrypted-search-{}",
            crate::id_mint::scratch_token()
        ));
        let storage = Storage::at(root.clone());
        let repository = storage.repository().unwrap();
        for workspace in ["ws_a", "ws_b"] {
            let session = format!("session_{workspace}");
            repository
                .create_session(workspace, &json!({ "id": session }), SessionOrigin::Local)
                .unwrap();
            let message = format!("message_{workspace}");
            repository
                .put_message(
                    workspace,
                    &json!({"id": message, "sessionId": session, "role":"user","time":{"created":1}}),
                )
                .unwrap();
            repository
                .put_part(
                    workspace,
                    &json!({"id": format!("part_{workspace}"), "messageId": message, "sessionId": session, "type":"text","text":"needle confidential"}),
                )
                .unwrap();
        }
        let found = find(&storage, "ws_a", "needle", 20).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].session_id, "session_ws_a");
        assert_eq!(found[0].message_id, "message_ws_a");
        assert!(found[0].text.contains("needle confidential"));
        assert!(find(&storage, "ws_a", "absent", 20).unwrap().is_empty());
        assert!(find(&storage, "ws_a", "[", 20).is_err());
        let raw = std::fs::read(root.join("local").join("ellmgate.db")).unwrap();
        assert!(!raw.windows(6).any(|window| window == b"needle"));
        drop(repository);
        drop(storage);
        let _ = std::fs::remove_dir_all(root);
    }
}
