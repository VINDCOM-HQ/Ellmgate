use anyhow::Result;
use ellmgate_engine_api::catalog::{AgentProfile, ProviderInfo, Skill, SlashCommand};
use ellmgate_engine_api::device_report::DeviceReport;
use ellmgate_engine_api::mcp::{McpAuthorizationStarted, McpInventory, McpResourceInfo};
use ellmgate_engine_api::memory::MemoryFact;
use ellmgate_engine_api::settings::{EffectiveSettings, ProvisioningResult};
use ellmgate_engine_api::{Data, EngineVersionInfo, SystemHealth};

use super::call::{accept, decode, refusal_of};
use super::{Client, segment};
use crate::models::{McpReply, ProvisionOutcome, provision_outcome};

const FILE_SEARCH_LIMIT: &str = "50";
const MEMORY_PAGE_LIMIT: &str = "500";
const MAX_MCP_BODY_BYTES: usize = 64 * 1024;

impl Client {
    pub async fn system_health(&self) -> Result<SystemHealth> {
        decode(self.get("/system/health"), "getSystemHealth").await
    }

    pub async fn engine_version(&self) -> Result<EngineVersionInfo> {
        decode(self.get("/system/version"), "getSystemVersion").await
    }

    pub async fn device_reports(&self) -> Result<Vec<DeviceReport>> {
        self.list("/system/device-reports", &[], "listDeviceReports")
            .await
    }

    pub async fn list_providers(&self) -> Result<Vec<ProviderInfo>> {
        decode(self.get("/providers"), "listProviders").await
    }

    pub async fn provision_config(&self) -> Result<ProvisionOutcome> {
        provision_outcome(
            decode::<ProvisioningResult>(
                self.request(reqwest::Method::POST, "/provisioning/applications")
                    .long_running(),
                "applyProvisioning",
            )
            .await,
        )
    }

    pub async fn refresh_config(&self) -> Result<ProvisionOutcome> {
        provision_outcome(
            decode::<ProvisioningResult>(
                self.request(reqwest::Method::POST, "/provisioning/refreshes")
                    .long_running(),
                "refreshProvisioning",
            )
            .await,
        )
    }

    pub async fn list_commands(&self) -> Result<Vec<SlashCommand>> {
        self.list("/slash-commands", &[], "listSlashCommands").await
    }

    pub async fn list_agents(&self) -> Result<Vec<AgentProfile>> {
        self.list("/agent-profiles", &[], "listAgentProfiles").await
    }

    pub async fn list_skills(&self) -> Result<Vec<Skill>> {
        self.list("/skills", &[], "listSkills").await
    }

    pub async fn effective_settings(&self) -> Result<EffectiveSettings> {
        decode(self.get("/settings/effective"), "getEffectiveSettings").await
    }

    pub async fn mcp_inventory(&self) -> Result<McpInventory> {
        decode(self.get("/mcp-inventory"), "getMcpInventory").await
    }

    pub async fn list_resources(&self) -> Result<Vec<McpResourceInfo>> {
        self.list("/mcp-resources", &[], "listMcpResources").await
    }

    async fn mcp_reply<T: serde::de::DeserializeOwned>(
        &self,
        builder: crate::transport::ReqBuilder,
    ) -> Result<McpReply<T>> {
        let response = builder.send().await?;
        let status = response.status().as_u16();
        if !response.status().is_success() {
            let refusal = refusal_of(response).await;
            return Ok(McpReply {
                status,
                error_code: Some(refusal.code),
                data: None,
            });
        }
        let bytes = super::call::bounded_bytes(response, MAX_MCP_BODY_BYTES).await;
        let data = bytes
            .filter(|bytes| !bytes.is_empty())
            .and_then(|bytes| serde_json::from_slice::<Data<T>>(&bytes).ok())
            .map(Data::into_inner);
        Ok(McpReply {
            status,
            error_code: None,
            data,
        })
    }

    pub async fn mcp_authorize(&self, name: &str) -> Result<McpReply<McpAuthorizationStarted>> {
        let path = format!("/mcp-servers/{}/authorizations", segment(name));
        self.mcp_reply(self.request(reqwest::Method::POST, &path))
            .await
    }

    pub async fn mcp_revoke_credential(&self, name: &str) -> Result<McpReply<()>> {
        let path = format!("/mcp-servers/{}/credential", segment(name));
        self.mcp_reply(self.request(reqwest::Method::DELETE, &path))
            .await
    }

    pub async fn memory_list(&self) -> Result<Vec<MemoryFact>> {
        self.pages("/memories", &[("limit", MEMORY_PAGE_LIMIT)], "listMemories")
            .await
    }

    pub async fn memory_forget(&self, id: &str) -> Result<()> {
        accept(
            self.request(
                reqwest::Method::DELETE,
                &format!("/memories/{}", segment(id)),
            ),
            "forgetMemory",
        )
        .await
    }

    pub async fn find_files(&self, query: &str) -> Result<Vec<String>> {
        self.list(
            "/workspaces/current/search/files",
            &[
                ("query", query),
                ("kind", "file"),
                ("limit", FILE_SEARCH_LIMIT),
            ],
            "searchWorkspaceFiles",
        )
        .await
    }
}
