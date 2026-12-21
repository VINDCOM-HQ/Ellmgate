import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { integrationServiceAccountTable } from "#schema"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { ApiError, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { createSyntheticIntegrationUser } from "#lib/server/integration-access-key.ts"
import {
  CreateIntegrationServiceAccount,
  integrationServiceAccountFields,
} from "#lib/server/integration-service-account.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const data = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select(integrationServiceAccountFields)
        .from(integrationServiceAccountTable)
        .where(eq(integrationServiceAccountTable.tenantId, auth.tenantId))
        .orderBy(integrationServiceAccountTable.label, integrationServiceAccountTable.id),
    )
    return Response.json({ data })
  } catch (error) {
    return handleError(error)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, CreateIntegrationServiceAccount)
    return await createdOnce("integration-service-accounts", request, auth, body, async () => {
      const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
        const createdBy = await resolveActorUserId(auth)
        if (!createdBy) throw new ApiError(409, "your administrator account is not provisioned in this deployment")
        const id = randomUUID()
        const actingUserId = await createSyntheticIntegrationUser(tx, {
          tenantId: auth.tenantId,
          keyId: id,
          label: body.label,
          durable: true,
        })
        const [row] = await tx
          .insert(integrationServiceAccountTable)
          .values({ id, tenantId: auth.tenantId, actingUserId, label: body.label, createdBy })
          .returning(integrationServiceAccountFields)
        if (!row) throw new Error("service account insert returned no row")
        await recordCredentialChange(auth, request, 201, {
          resource: "integration_service_account",
          resourceId: id,
          fields: ["label", "actingUserId"],
          after: { enabled: row.enabled },
        })
        return row
      })
      return createdResponse(request, data.id, { data })
    })
  } catch (error) {
    return handleError(error)
  }
}
