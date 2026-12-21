import { z } from "zod"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { apiErrorResponse, handleError, parseInput } from "#lib/server/api-utils.ts"
import { PersonaTriggerResults } from "#lib/server/persona-trigger-results.ts"
import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, AUDIT_TRAIL_VIEW_PERMISSIONS)
    const id = parseInput(z.uuid(), params.id)
    const persona = await PersonaTriggerResults.personaFor(auth.tenantId, id)
    if (!persona) return apiErrorResponse({ status: 404, message: "Persona not found" })
    const results = await PersonaTriggerResults.forHarness(auth.tenantId, persona.harness)
    await auditLog(auth, request, 200, PersonaTriggerResults.readRecord(id))
    return Response.json(
      { data: { personaName: persona.name, results } },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
