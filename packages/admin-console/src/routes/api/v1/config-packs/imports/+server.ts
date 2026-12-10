import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { applyPackWithAudit, isSectionKey, type ApplyResult } from "#lib/server/config-pack.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

function changedSections(sections: readonly string[], results: Readonly<Record<string, ApplyResult>>): string[] {
  return sections.filter((section) => {
    const result = results[section]
    return result !== undefined && result.created + result.updated > 0
  })
}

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

    await recordConsoleChange(auth, request, 200, {
      before: memoryAudit ? { memoryConfig: memoryAudit.before } : null,
      after: memoryAudit ? { memoryConfig: memoryAudit.after } : null,
      fields: changedSections(selectedSections, results),
      details: { sections: selectedSections, strategy: body.strategy },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "config-pack")

    return Response.json({ data: { results } })
  } catch (e) {
    return handleError(e)
  }
}
