import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { loadLanguagePolicy, saveLanguagePolicy, type StoredLanguagePolicy } from "#lib/server/language-policy.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

function toView(stored: StoredLanguagePolicy) {
  return { ...stored.policy, configured: stored.configured, updatedAt: stored.updatedAt }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const stored = await loadLanguagePolicy(auth.tenantId)
    return Response.json({ data: toView(stored) }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const update = await parseBody(request, LanguagePolicy.Update)
    const change = await saveLanguagePolicy(auth.tenantId, update)
    await recordConsoleChange(auth, request, 200, {
      before: change.before,
      after: change.after.policy,
      details: { section: "language-policy" },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "language-policy")
    return Response.json({ data: toView(change.after) }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
