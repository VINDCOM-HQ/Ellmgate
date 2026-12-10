import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { loadMemoryConfig, saveMemoryConfig } from "#lib/server/memory-config-store.ts"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { z } from "zod"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const MemoryUpdateRequest = MemoryConfig.Update.extend({
  confirmGatewayRetention: z.literal(true).optional(),
})

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const config = await loadMemoryConfig(auth.tenantId)
    return Response.json({ data: config }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const { confirmGatewayRetention, ...update } = await parseBody(request, MemoryUpdateRequest)
    const gatewayRetentionConfirmed = confirmGatewayRetention === true
    const change = await saveMemoryConfig(auth.tenantId, update, { gatewayRetentionConfirmed })
    await recordConsoleChange(auth, request, 200, {
      before: change.before,
      after: change.after,
      details: { section: "memory", gatewayRetentionConfirmed },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "memory")
    return Response.json({ data: change.after }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
