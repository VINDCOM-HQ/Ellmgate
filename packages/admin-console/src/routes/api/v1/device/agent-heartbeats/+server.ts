import { nowMs } from "@vindcom/admin-console-core/clock"
import { ShadowAiAgent } from "@vindcom/platform-core/schemas/shadow-ai-agent"
import { issuesOf } from "@vindcom/platform-core/http/api-error"
import { handleError } from "#lib/server/api-utils.ts"
import { deviceProofDeps } from "#lib/server/enrollment/activation-store.ts"
import { allowEnrollmentRequest } from "#lib/server/enrollment/rate-limits.ts"
import { readStrictJson } from "#lib/server/enrollment/request-body.ts"
import { NO_STORE, invalidRequestResponse, rateLimitedResponse, UNREADABLE_BODY } from "#lib/server/enrollment/http.ts"
import {
  allowDeviceAgentAddress,
  requireDeviceAgent,
  type DeviceAgentCallerDeps,
} from "#lib/server/enrollment/device-agent-caller.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { shadowAiAgentPolicyContext } from "#lib/server/shadow-ai-agent-policy-context.ts"
import type { RequestHandler } from "./$types"

const deps: DeviceAgentCallerDeps = {
  proof: deviceProofDeps,
  allow: allowEnrollmentRequest,
  licensed: async (tenantId) => hasLicenseFeature(await getEffectiveLicenseContext(tenantId), "shadowAi"),
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    if (!(await allowDeviceAgentAddress(deps, request))) return rateLimitedResponse()
    const caller = await requireDeviceAgent(deps, request, "agent_heartbeat")
    if (caller.kind === "respond") return caller.response
    const raw = await readStrictJson(request, ShadowAiAgent.MAX_HEARTBEAT_BYTES)
    if (!raw.ok) return invalidRequestResponse(UNREADABLE_BODY)
    const heartbeat = ShadowAiAgent.Heartbeat.safeParse(raw.value)
    if (!heartbeat.success) return invalidRequestResponse(issuesOf(heartbeat.error))
    const shadowAi = await loadShadowAi()
    const { policyVersion } = await shadowAi.recordAgentHeartbeat(
      {
        tenantId: caller.activation.tenantId,
        deviceId: caller.activation.id,
        heartbeat: heartbeat.data,
        receivedAt: new Date(nowMs()),
      },
      shadowAiAgentPolicyContext(),
    )
    const body: ShadowAiAgent.HeartbeatReply = { data: { accepted: true, policyVersion } }
    return Response.json(ShadowAiAgent.HeartbeatReply.parse(body), { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
