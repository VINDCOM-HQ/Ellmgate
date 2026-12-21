import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { integrationKeyPolicyTable } from "#schema"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { assertActivatableMcpServerNames } from "#lib/server/integration-access-key.ts"
import { IntegrationKeyRoles } from "#lib/server/integration-key-roles.ts"
import { CreateIntegrationPolicy, policyFields } from "./contracts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const data = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select(policyFields)
        .from(integrationKeyPolicyTable)
        .where(eq(integrationKeyPolicyTable.tenantId, auth.tenantId))
        .orderBy(integrationKeyPolicyTable.label, integrationKeyPolicyTable.id),
    )
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, CreateIntegrationPolicy)
    return await createdOnce("integration-key-policies", request, auth, body, async () => {
      const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
        await IntegrationKeyRoles.assertAssignable(auth.tenantId, body.roleIds)
        await assertActivatableMcpServerNames(auth.tenantId, body.mcpServerNames)
        const [policy] = await tx
          .insert(integrationKeyPolicyTable)
          .values({ ...body, id: randomUUID(), tenantId: auth.tenantId })
          .returning(policyFields)
        if (!policy) throw new Error("integration policy insert returned no row")
        const { label, id, createdAt, updatedAt, ...settings } = policy
        await recordCredentialChange(auth, request, 201, {
          resource: "integration_key_policy",
          resourceId: id,
          fields: ["label"],
          after: settings,
        })
        return policy
      })
      return createdResponse(request, data.id, { data }, { "Cache-Control": "no-store" })
    })
  } catch (error) {
    return handleError(error)
  }
}
