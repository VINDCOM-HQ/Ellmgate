use ellmgate_gateway::mcp::ResolvedMcpAccess;

use crate::mcp_support::PolicyPlaneAdmin;

impl PolicyPlaneAdmin {
    pub(crate) fn set_access(&self, access: ResolvedMcpAccess) {
        *self
            .access
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = access;
    }
}
