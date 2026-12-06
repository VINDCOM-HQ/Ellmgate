import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { applyPackWithAudit, isSectionKey } from "#lib/server/config-pack.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const importSchema = z.strictObject({
  yaml: z.string().min(1).max(5_000_000),
  sections: z.array(z.string()).min(1),
  strategy: z.enum(["skip", "overwrite"]).default("skip"),
})

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const body = await parseBody(request, importSchema)
    const selectedSections = body.sections.filter(isSectionKey)

    if (selectedSections.length === 0) {
      throw validationError("sections", "No valid sections specified")
    }

    const { results, memoryAudit } = await applyPackWithAudit(auth.tenantId, body.yaml, selectedSections, body.strategy)

    await auditLog(auth, request, 200, {
      details: { sections: selectedSections, strategy: body.strategy, ...(memoryAudit ? { memory: memoryAudit } : {}) },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "config-pack")

    return Response.json({ data: { results } })
  } catch (e) {
    return handleError(e)
  }
}
