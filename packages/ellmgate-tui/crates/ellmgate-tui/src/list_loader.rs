use ellmgate_app_core::device_report_view::shadow_ai_rows;
use ellmgate_client::Client;
use ellmgate_client::api::catalog::{AgentMode, AgentProfile};
use ellmgate_client::api::version::{Edition, StorageState};

use crate::runtime;
use crate::state::{ENGINE_ROW_PREFIX, ListKind, ListRow};

type Row = (String, String, String);

fn row(label: &str, detail: String) -> Row {
    (
        String::new(),
        format!("{ENGINE_ROW_PREFIX} {label}"),
        detail,
    )
}

async fn engine_status_rows(client: &Client) -> Vec<Row> {
    let mut rows = match client.engine_version().await {
        Ok(info) => vec![
            row("version", info.version),
            row(
                "api",
                format!("{} rev {}", info.api.version, info.api.revision),
            ),
            row(
                "edition",
                String::from(match info.edition {
                    Edition::Community => "community",
                    Edition::Enterprise => "enterprise",
                }),
            ),
        ],
        Err(_) => vec![row("version", String::from("not reported"))],
    };
    let health = match client.system_health().await {
        Ok(health) => match health.storage.state {
            StorageState::Ready => "healthy",
            StorageState::Locked => "storage locked",
            StorageState::Fault => "storage fault",
        },
        Err(_) => "unreachable",
    };
    rows.push(row("health", health.to_string()));
    rows
}

fn agent_rows(agents: Vec<AgentProfile>) -> Vec<ListRow> {
    agents
        .into_iter()
        .filter(|agent| agent.mode != AgentMode::Subagent && agent.hidden != Some(true))
        .map(|agent| ListRow {
            id: agent.name.clone(),
            label: agent.name,
            detail: agent.description.unwrap_or_default(),
            accent: agent.color,
        })
        .collect()
}

pub(crate) async fn load_list(client: &Client, kind: ListKind) -> Vec<ListRow> {
    match kind {
        ListKind::Agents => agent_rows(client.list_agents().await.unwrap_or_default()),
        other => load_plain_rows(client, other)
            .await
            .into_iter()
            .map(ListRow::from)
            .collect(),
    }
}

async fn load_plain_rows(client: &Client, kind: ListKind) -> Vec<Row> {
    match kind {
        ListKind::Skills => client
            .list_skills()
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|skill| (skill.name.clone(), skill.name, skill.description))
            .collect(),
        ListKind::Memory => client
            .memory_list()
            .await
            .map(|facts| {
                facts
                    .into_iter()
                    .map(|fact| {
                        let text: String = fact.text.chars().take(64).collect();
                        (fact.id, text, fact.hall)
                    })
                    .collect()
            })
            .unwrap_or_default(),
        ListKind::Status => {
            let mut rows = engine_status_rows(client).await;
            let inventory = runtime::fetch_mcp_inventory(client).await;
            for server in &inventory.servers {
                rows.push((
                    String::new(),
                    format!("mcp {}", server.name),
                    inventory.effective_state(server).label().to_string(),
                ));
            }
            let reports = client.device_reports().await.unwrap_or_default();
            rows.extend(shadow_ai_rows(&reports));
            rows
        }
        ListKind::Recovery => client
            .recoverable_sessions()
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|id| {
                let short: String = id.chars().take(20).collect();
                (id, short, String::from("interrupted"))
            })
            .collect(),
        ListKind::Lessons => client
            .list_lessons()
            .await
            .unwrap_or_default()
            .iter()
            .map(crate::state::lesson_row)
            .collect(),
        ListKind::Agents
        | ListKind::KillAgents
        | ListKind::Drafts
        | ListKind::StatusConfig
        | ListKind::BackgroundProcesses => Vec::new(),
    }
}

#[cfg(test)]
#[path = "list_loader_tests.rs"]
mod tests;
