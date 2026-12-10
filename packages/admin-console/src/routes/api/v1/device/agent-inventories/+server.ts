import { nowMs } from "@vindcom/admin-console-core/clock"
import { ShadowAiAgent } from "@vindcom/platform-core/schemas/shadow-ai-agent"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { parseBoundedJson, readBoundedBytes } from "#lib/server/bounded-json.ts"
import { acceptedResponse } from "#lib/server/operational-log-http.ts"
import { fingerprint, ingestOnce, readIdempotencyKey } from "#lib/server/operational-log-idempotency.ts"
import { deviceProofDeps } from "#lib/server/enrollment/activation-store.ts"
import { allowEnrollmentRequest } from "#lib/server/enrollment/rate-limits.ts"
import { rateLimitedResponse } from "#lib/server/enrollment/http.ts"
import {
  allowDeviceAgentAddress,
  requireDeviceAgent,
  type DeviceAgentCallerDeps,
} from "#lib/server/enrollment/device-agent-caller.ts"
import { createShadowAiMailHost } from "#lib/server/enterprise/hosts/shadow-ai-mail-host.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { RequestHandler } from "./$types"

const deps: DeviceAgentCallerDeps = {
  proof: deviceProofDeps,
  allow: allowEnrollmentRequest,
  licensed: async (tenantId) => hasLicenseFeature(await getEffectiveLicenseContext(tenantId), "shadowAi"),
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    if (!(await allowDeviceAgentAddress(deps, request))) return rateLimitedResponse()
    const caller = await requireDeviceAgent(deps, request, "agent_inventory")
    if (caller.kind === "respond") return caller.response
    const { tenantId, id: deviceId } = caller.activation
    const idempotencyKey = readIdempotencyKey(request)
    const bytes = await readBoundedBytes(request, ShadowAiAgent.MAX_INVENTORY_BYTES)
    const inventory = parseBoundedJson(bytes, ShadowAiAgent.Inventory)
    const shadowAi = await loadShadowAi()
    const outcome = await ingestOnce(
      `shadow-ai-agent:${tenantId}:${deviceId}`,
      idempotencyKey,
      await fingerprint(bytes),
      async () => {
        const recorded = await shadowAi.recordMachineInventory({
          tenantId,
          deviceId,
          inventory,
          receivedAt: new Date(nowMs()),
        })
        for (const notice of recorded.notices)
          void shadowAi
            .notifyNewFindings(notice, {
              mail: createShadowAiMailHost(),
              reportFailure: (message, error) => logger.error(message, { error }),
            })
            .catch((error: unknown) => logger.error("Shadow AI alerts could not be raised", { error }))
        if (!recorded.complete)
          throw new ApiError(503, "The inventory was not fully stored; send it again", "shadow_ai_inventory_incomplete")
        return recorded.linkedAccounts + recorded.unlinkedAccounts
      },
    )
    return acceptedResponse(outcome.accepted, outcome.replayed)
  } catch (e) {
    return handleError(e)
  }
}
