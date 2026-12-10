import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { loadMemoryPolicy, saveMemoryPolicy, type StoredMemoryPolicy } from "#lib/server/memory-policy-store.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

function toView(stored: StoredMemoryPolicy) {
  return { ...stored.policy, configured: stored.configured, invalid: stored.invalid, updatedAt: stored.updatedAt }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    return Response.json({ data: toView(await loadMemoryPolicy(auth.tenantId)) }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const update = await parseBody(request, MemoryPolicy.Update)
    const change = await saveMemoryPolicy(auth.tenantId, update)
    await recordConsoleChange(auth, request, 200, {
      before: change.before,
      after: change.after.policy,
      details: { section: "memory-policy" },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "memory-policy")
    return Response.json({ data: toView(change.after) }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
