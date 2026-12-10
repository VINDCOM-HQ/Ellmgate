import { and, eq } from "drizzle-orm"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { withTenantDbTransaction } from "#db"
import { elevatedExecutionEntryTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { apiErrorResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { entryView, storedValues } from "#lib/server/elevated-execution/entries.ts"
import { assertTargetsInTenant, normalisedInput } from "#lib/server/elevated-execution/targets.ts"
import {
  ENTRY_NOT_FOUND,
  NO_STORE,
  entryIdOf,
  publishElevatedExecutionChange,
} from "#lib/server/elevated-execution/http.ts"
import type { RequestHandler } from "./$types"

function ownedBy(id: string, tenantId: string) {
  return and(eq(elevatedExecutionEntryTable.id, id), eq(elevatedExecutionEntryTable.tenantId, tenantId))
}

function notFound(): Response {
  return apiErrorResponse({ status: 404, message: ENTRY_NOT_FOUND }, NO_STORE)
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const id = entryIdOf(params.id)
    const [row] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx.select().from(elevatedExecutionEntryTable).where(ownedBy(id, auth.tenantId)).limit(1),
    )
    if (!row) return notFound()
    return Response.json({ data: entryView(row) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PUT: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const id = entryIdOf(params.id)
    const updated = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const [before] = await tx.select().from(elevatedExecutionEntryTable).where(ownedBy(id, auth.tenantId)).limit(1)
      if (!before) return null
      const input = normalisedInput(await parseBody(request, ElevatedExecution.EntryInput))
      await assertTargetsInTenant(auth.tenantId, input)
      const actorId = await resolveActorUserId(auth)
      const [after] = await tx
        .update(elevatedExecutionEntryTable)
        .set({ ...storedValues(input), updatedBy: actorId, updatedAt: new Date() })
        .where(ownedBy(id, auth.tenantId))
        .returning()
      if (!after) return null
      await recordConsoleChangeAtomically(auth, request, 200, {
        resource: "elevated_execution_entry",
        resourceId: after.id,
        before,
        after,
        details: { action: "elevated_execution.update", entryId: after.id, mode: after.mode },
      })
      return after
    })
    if (!updated) return notFound()
    publishElevatedExecutionChange(auth.tenantId)
    return Response.json({ data: entryView(updated) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const id = entryIdOf(params.id)
    const deleted = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const [removed] = await tx.delete(elevatedExecutionEntryTable).where(ownedBy(id, auth.tenantId)).returning()
      if (!removed) return null
      await recordConsoleChangeAtomically(auth, request, 204, {
        resource: "elevated_execution_entry",
        resourceId: removed.id,
        before: removed,
        after: null,
        details: { action: "elevated_execution.delete", entryId: removed.id, mode: removed.mode },
      })
      return removed
    })
    if (!deleted) return notFound()
    publishElevatedExecutionChange(auth.tenantId)
    return new Response(null, { status: 204, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
