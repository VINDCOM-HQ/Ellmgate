import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { withTenantDbTransaction } from "#db"
import { integrationServiceAccountTable } from "#schema"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { disableSyntheticIntegrationUser } from "#lib/server/integration-access-key.ts"
import {
  integrationServiceAccountFields,
  UpdateIntegrationServiceAccount,
} from "#lib/server/integration-service-account.ts"
import type { RequestHandler } from "./$types"

const AccountId = z.string().uuid()

function accountBinding(tenantId: string, id: string) {
  return and(eq(integrationServiceAccountTable.tenantId, tenantId), eq(integrationServiceAccountTable.id, id))
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const id = parseInput(AccountId, params.id)
    const [data] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select(integrationServiceAccountFields)
        .from(integrationServiceAccountTable)
        .where(accountBinding(auth.tenantId, id)),
    )
    if (!data) throw new ApiError(404, "integration service account not found")
    return Response.json({ data })
  } catch (error) {
    return handleError(error)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(AccountId, params.id)
    const body = await parseBody(request, UpdateIntegrationServiceAccount)
    const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const binding = accountBinding(auth.tenantId, id)
      const [existing] = await tx
        .select({ ...integrationServiceAccountFields, actingUserId: integrationServiceAccountTable.actingUserId })
        .from(integrationServiceAccountTable)
        .where(binding)
        .for("update")
      if (!existing) throw new ApiError(404, "integration service account not found")

      const { actingUserId, ...current } = existing
      const label = body.label ?? current.label
      const enabled = body.enabled ?? current.enabled
      if (label === current.label && enabled === current.enabled) return current

      const [updated] = await tx
        .update(integrationServiceAccountTable)
        .set({ label, enabled })
        .where(binding)
        .returning(integrationServiceAccountFields)
      if (!updated) throw new Error("service account update returned no row")
      if (current.enabled && !enabled) await disableSyntheticIntegrationUser(actingUserId)

      await recordCredentialChange(auth, request, 200, {
        resource: "integration_service_account",
        resourceId: id,
        action: current.enabled && !enabled ? "integration_service_account.disable" : "update",
        fields: label === current.label ? [] : ["label"],
        before: { enabled: current.enabled },
        after: { enabled },
      })
      return updated
    })
    return Response.json({ data })
  } catch (error) {
    return handleError(error)
  }
}
