import { z } from "zod"
import { db } from "#db"
import { updateDismissedTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, handleError } from "#lib/server/api-utils.ts"
import type { RequestHandler } from "./$types"

const dismissSchema = z.strictObject({
  component: z.enum(["tui", "admin_console"]),
  version: z.string().min(1).max(32),
})

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const body = await parseBody(request, dismissSchema)

    await db()
      .insert(updateDismissedTable)
      .values({
        tenantId: auth.tenantId,
        component: body.component,
        version: body.version,
      })
      .onConflictDoNothing({
        target: [updateDismissedTable.tenantId, updateDismissedTable.component, updateDismissedTable.version],
      })

    await auditLog(auth, request, 200, {
      forceLog: true,
      resource: "update_notice",
      action: "update.dismiss",
      details: { component: body.component, version: body.version },
    })

    return Response.json(
      { data: { component: body.component, version: body.version, dismissed: true } },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
