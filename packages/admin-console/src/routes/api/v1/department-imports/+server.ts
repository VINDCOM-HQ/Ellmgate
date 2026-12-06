import { z } from "zod"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, handleError } from "#lib/server/api-utils.ts"
import { parseDepartmentImportCsv } from "#lib/server/department-logic.ts"
import { importDepartmentAssignments } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"

const importSchema = z.strictObject({
  csv: z.string().min(1).max(500_000),
})

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    const body = await parseBody(request, importSchema)
    const rows = parseDepartmentImportCsv(body.csv)
    const result = await importDepartmentAssignments(auth.tenantId, rows)
    await auditLog(auth, request, 200, {
      forceLog: true,
      details: { resource: "department", action: "import", ...result },
    })
    return Response.json({ data: result })
  } catch (e) {
    return handleError(e)
  }
}
