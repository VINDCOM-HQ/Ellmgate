import { error } from "@sveltejs/kit"
import { FLEET_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { AgentRegistrationId, loadAgentFleetDetail } from "#lib/server/agent-fleet-detail.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { guardPageLoad } from "#lib/server/page-auth.ts"
import type { PageServerLoad } from "./$types"

const NOT_FOUND = "Agent not found"

export const load: PageServerLoad = async ({ request, params, url }) => {
  const auth = await guardPageLoad(url, () => requireAnyPermission(request, FLEET_VIEW_PERMISSIONS))
  const agentId = AgentRegistrationId.safeParse(params.id)
  if (!agentId.success) error(404, NOT_FOUND)
  const agent = await loadAgentFleetDetail(auth.tenantId, agentId.data)
  if (!agent) error(404, NOT_FOUND)
  return { agent }
}
