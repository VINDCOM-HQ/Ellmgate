import { handleError } from "#lib/server/api-utils.ts"
import { deviceProofDeps } from "#lib/server/enrollment/activation-store.ts"
import { allowEnrollmentRequest } from "#lib/server/enrollment/rate-limits.ts"
import { rateLimitedResponse } from "#lib/server/enrollment/http.ts"
import {
  allowDeviceAgentAddress,
  requireDeviceAgent,
  type DeviceAgentCallerDeps,
} from "#lib/server/enrollment/device-agent-caller.ts"
import { loadUserKeySigner } from "#lib/server/enrollment/user-key-signing.ts"
import { signedJsonResponse } from "#lib/server/enrollment/user-key-http.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { shadowAiAgentPolicyContext } from "#lib/server/shadow-ai-agent-policy-context.ts"
import type { RequestHandler } from "./$types"

const deps: DeviceAgentCallerDeps = {
  proof: deviceProofDeps,
  allow: allowEnrollmentRequest,
  licensed: async (tenantId) => hasLicenseFeature(await getEffectiveLicenseContext(tenantId), "shadowAi"),
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    if (!(await allowDeviceAgentAddress(deps, request))) return rateLimitedResponse()
    const caller = await requireDeviceAgent(deps, request, "agent_policy")
    if (caller.kind === "respond") return caller.response
    const shadowAi = await loadShadowAi()
    const policy = await shadowAi.agentPolicy(caller.activation.tenantId, shadowAiAgentPolicyContext())
    if (!policy) throw new ApiError(503, "The Shadow AI catalogue is not available", "shadow_ai_catalogue_unavailable")
    const signer = await loadUserKeySigner(caller.activation.tenantId)
    const signature = await signer.signAgentPolicy({
      enrollmentId: caller.activation.id,
      nonce: caller.proof.nonce,
      audience: caller.activation.deviceKeyThumbprint,
      rawBody: policy.rawBody,
    })
    return signedJsonResponse(policy.rawBody, signature)
  } catch (e) {
    return handleError(e)
  }
}
