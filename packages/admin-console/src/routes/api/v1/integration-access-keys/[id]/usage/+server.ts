import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { loadIntegrationKeyUsage, parseIntegrationKeyUsageDays } from "#lib/server/integration-key-usage.ts"
import type { RequestHandler } from "./$types"

const KeyId = z.string().uuid()

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const keyId = parseInput(KeyId, params.id)
    const days = parseIntegrationKeyUsageDays(url.searchParams.get("days"))
    const data = await loadIntegrationKeyUsage({ tenantId: auth.tenantId, keyId, days })
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
