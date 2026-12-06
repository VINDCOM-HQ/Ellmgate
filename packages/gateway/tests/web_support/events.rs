use ellmgate_gateway::admin::WebAccessEvent;
use ellmgate_gateway::ids::TenantId;

use crate::web_support::Harness;

impl Harness {
    pub(crate) async fn events_eventually(
        &self,
        tenant: TenantId,
        count: usize,
    ) -> Vec<WebAccessEvent> {
        for _ in 0..80 {
            let events = self.admin.events_for(tenant);
            if events.len() >= count {
                return events;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        self.admin.events_for(tenant)
    }
}
