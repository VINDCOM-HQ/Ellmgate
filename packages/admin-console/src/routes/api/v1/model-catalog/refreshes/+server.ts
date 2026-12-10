import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { refreshModelsDevCatalog } from "#lib/server/models-dev.ts"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    await refreshModelsDevCatalog()
    await recordConsoleChange(auth, request, 200, { resource: "model_catalog", action: "catalog.refresh", fields: [] })
    return Response.json(
      { data: { refreshedAt: HouseTimestamp.of(Date.now()) } },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
