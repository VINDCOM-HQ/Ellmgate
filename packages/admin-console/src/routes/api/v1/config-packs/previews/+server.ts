import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { previewPack } from "#lib/server/config-pack.ts"
import { loadMemoryConfig } from "#lib/server/memory-config-store.ts"
import type { RequestHandler } from "./$types"

const previewSchema = z.strictObject({
  yaml: z.string().min(1).max(5_000_000),
})

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const body = await parseBody(request, previewSchema)

    const preview = previewPack(body.yaml, await loadMemoryConfig(auth.tenantId))
    return Response.json({ data: preview })
  } catch (e) {
    return handleError(e)
  }
}
