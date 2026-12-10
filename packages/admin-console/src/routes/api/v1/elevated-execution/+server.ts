import { asc, eq } from "drizzle-orm"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { withTenantDbTransaction } from "#db"
import { elevatedExecutionEntryTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { ApiError, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { entryView, storedValues } from "#lib/server/elevated-execution/entries.ts"
import { assertTargetsInTenant, normalisedInput } from "#lib/server/elevated-execution/targets.ts"
import { NO_STORE, publishElevatedExecutionChange } from "#lib/server/elevated-execution/http.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const rows = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select()
        .from(elevatedExecutionEntryTable)
        .where(eq(elevatedExecutionEntryTable.tenantId, auth.tenantId))
        .orderBy(asc(elevatedExecutionEntryTable.createdAt)),
    )
    return Response.json({ data: rows.map(entryView) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const input = normalisedInput(await parseBody(request, ElevatedExecution.EntryInput))
    await assertTargetsInTenant(auth.tenantId, input)
    return await createdOnce("elevated-execution", request, auth, input, async () => {
      const actorId = await resolveActorUserId(auth)
      const created = await withTenantDbTransaction(auth.tenantId, async (tx) => {
        const [inserted] = await tx
          .insert(elevatedExecutionEntryTable)
          .values({ tenantId: auth.tenantId, ...storedValues(input), createdBy: actorId, updatedBy: actorId })
          .returning()
        if (!inserted) throw new ApiError(500, "The entry could not be saved")
        await recordConsoleChangeAtomically(auth, request, 201, {
          resource: "elevated_execution_entry",
          resourceId: inserted.id,
          before: null,
          after: inserted,
          details: { action: "elevated_execution.create", entryId: inserted.id, mode: inserted.mode },
        })
        return inserted
      })
      publishElevatedExecutionChange(auth.tenantId)
      return createdResponse(request, created.id, { data: entryView(created) }, NO_STORE)
    })
  } catch (e) {
    return handleError(e)
  }
}
