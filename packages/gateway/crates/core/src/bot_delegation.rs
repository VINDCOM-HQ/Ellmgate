use uuid::Uuid;

pub const BOT_AZP: &str = "ellmgate-bot-host";
pub const MAX_DELEGATED_TOOLS: usize = 32;
pub const MAX_DELEGATED_MCP_SERVERS: usize = 32;
pub const MAX_DELEGATED_NAME_LEN: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelegationGrant {
    pub bot_host_id: Uuid,
    pub replica_id: Uuid,
    pub key_thumbprint: [u8; 32],
    pub epoch: u64,
    pub issued_at: i64,
    pub tools: Vec<String>,
    pub mcp_servers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Delegation {
    bot_host_id: Uuid,
    replica_id: Uuid,
    key_thumbprint: [u8; 32],
    epoch: u64,
    issued_at: i64,
    tools: Vec<String>,
    mcp_servers: Vec<String>,
}

fn distinct_names(names: &[String], max_count: usize) -> bool {
    names.len() <= max_count
        && names.iter().enumerate().all(|(index, name)| {
            (1..=MAX_DELEGATED_NAME_LEN).contains(&name.chars().count())
                && !name.chars().any(|c| c.is_ascii_control())
                && !names[..index].contains(name)
        })
}

impl Delegation {
    #[must_use]
    pub fn new(grant: DelegationGrant) -> Option<Self> {
        let valid = grant.epoch > 0
            && !grant.bot_host_id.is_nil()
            && !grant.replica_id.is_nil()
            && distinct_names(&grant.tools, MAX_DELEGATED_TOOLS)
            && distinct_names(&grant.mcp_servers, MAX_DELEGATED_MCP_SERVERS);
        valid.then_some(Self {
            bot_host_id: grant.bot_host_id,
            replica_id: grant.replica_id,
            key_thumbprint: grant.key_thumbprint,
            epoch: grant.epoch,
            issued_at: grant.issued_at,
            tools: grant.tools,
            mcp_servers: grant.mcp_servers,
        })
    }

    #[must_use]
    pub fn bot_host_id(&self) -> Uuid {
        self.bot_host_id
    }

    #[must_use]
    pub fn replica_id(&self) -> Uuid {
        self.replica_id
    }

    #[must_use]
    pub fn key_thumbprint(&self) -> &[u8; 32] {
        &self.key_thumbprint
    }

    #[must_use]
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    #[must_use]
    pub fn issued_at(&self) -> i64 {
        self.issued_at
    }

    #[must_use]
    pub fn tools(&self) -> &[String] {
        &self.tools
    }

    #[must_use]
    pub fn mcp_servers(&self) -> &[String] {
        &self.mcp_servers
    }

    #[must_use]
    pub fn allows_tool(&self, tool: &str) -> bool {
        self.tools.iter().any(|granted| granted == tool)
    }

    #[must_use]
    pub fn allows_mcp_server(&self, server: &str) -> bool {
        self.mcp_servers.iter().any(|granted| granted == server)
    }
}

#[cfg(test)]
#[path = "bot_delegation_tests.rs"]
mod tests;
