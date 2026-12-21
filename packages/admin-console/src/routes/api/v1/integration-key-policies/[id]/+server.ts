import { withTenantDbTransaction } from "#db"
import { integrationKeyPolicyTable } from "#schema"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { DisableIntegrationGrant, IntegrationPolicyId, policyBinding, policyFields } from "../contracts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const id = parseInput(IntegrationPolicyId, params.id)
    const [data] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx.select(policyFields).from(integrationKeyPolicyTable).where(policyBinding(auth.tenantId, id)),
    )
    if (!data) throw new ApiError(404, "integration key policy not found")
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(IntegrationPolicyId, params.id)
    await parseBody(request, DisableIntegrationGrant)
    const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const binding = policyBinding(auth.tenantId, id)
      const [current] = await tx.select(policyFields).from(integrationKeyPolicyTable).where(binding).for("update")
      if (!current) throw new ApiError(404, "integration key policy not found")
      if (!current.enabled) return current

      const [updated] = await tx
        .update(integrationKeyPolicyTable)
        .set({ enabled: false })
        .where(binding)
        .returning(policyFields)
      if (!updated) throw new Error("integration policy update returned no row")
      await recordCredentialChange(auth, request, 200, {
        resource: "integration_key_policy",
        resourceId: id,
        action: "integration_key_policy.disable",
        before: { enabled: true },
        after: { enabled: false },
      })
      return updated
    })
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
