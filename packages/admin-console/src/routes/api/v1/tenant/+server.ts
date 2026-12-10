import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { requestedTenantFields, tenantChangeAction } from "./tenant-change-audit"
import { TenantSettingsUpdate, tenantSettingsColumns, updateTenantSettings } from "#lib/server/tenant-settings-update.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)

    const [tenant] = await db()
      .select(tenantSettingsColumns)
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1)

    if (!tenant) {
      return apiErrorResponse({ status: 404, message: "Tenant not found" })
    }
    return Response.json({ data: { ...tenant, defaultAgents: AppDefaultAgents.stored(tenant.defaultAgents) } })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const body = await parseBody(request, TenantSettingsUpdate)
    const change = await updateTenantSettings(auth.tenantId, body)
    if (!change) {
      return apiErrorResponse({ status: 404, message: "Tenant not found" })
    }

    await recordConsoleChange(auth, request, 200, {
      resource: "tenant",
      resourceId: auth.tenantId,
      action: tenantChangeAction(body),
      before: change.previous,
      after: change.updated,
      fields: requestedTenantFields(body),
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "tenant")
    return Response.json({ data: change.updated })
  } catch (e) {
    return handleError(e)
  }
}
