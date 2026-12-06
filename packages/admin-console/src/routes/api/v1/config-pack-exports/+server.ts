import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { assemblePack, isSectionKey } from "#lib/server/config-pack.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    const sectionsParam = url.searchParams.get("sections") ?? ""
    const sectionNames = sectionsParam.split(",").map((s) => s.trim())
    const requestedSections = sectionNames.filter(isSectionKey)

    if (requestedSections.length === 0) {
      throw validationError("sections", "No valid sections specified")
    }

    const name = url.searchParams.get("name") ?? "Config Pack"
    const description = url.searchParams.get("description") ?? ""

    const yamlContent = await assemblePack(auth.tenantId, requestedSections, {
      name,
      description,
      exportedBy: auth.email || "unknown",
    })

    await auditLog(auth, request, 200, { forceLog: true })

    const datePart = new Date().toISOString().slice(0, 10)
    const filename = `config-pack-${datePart}.yaml`

    return new Response(yamlContent, {
      headers: {
        "Content-Type": "application/yaml",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
