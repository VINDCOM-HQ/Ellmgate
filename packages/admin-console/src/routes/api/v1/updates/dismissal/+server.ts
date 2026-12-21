import { z } from "zod"
import { UPDATE_COMPONENTS } from "#lib/update-notice.ts"
import { db } from "#db"
import { updateDismissedTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, handleError } from "#lib/server/api-utils.ts"
import type { RequestHandler } from "./$types"

const dismissSchema = z.strictObject({
  component: z.enum(UPDATE_COMPONENTS),
  version: z.string().min(1).max(64),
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

    await recordConsoleChange(auth, request, 200, {
      resource: "update_notice",
      resourceKey: `${body.component}:${body.version}`,
      action: "update.dismiss",
      before: null,
      after: { component: body.component, version: body.version },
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
