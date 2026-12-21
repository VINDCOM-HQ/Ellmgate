import { randomUUID } from "node:crypto"
import { withTenantDbTransaction } from "#db"
import { integrationKeyApprovalTable, integrationKeyPolicyTable } from "#schema"
import { ApiError, createdResponse, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { assertAssignableHumanUser } from "#lib/server/integration-access-key.ts"
import {
  approvalFields,
  approvalPolicyBinding,
  CreateIntegrationApproval,
  IntegrationPolicyId,
  policyBinding,
} from "../../contracts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const policyId = parseInput(IntegrationPolicyId, params.id)
    const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const [policy] = await tx
        .select({ id: integrationKeyPolicyTable.id })
        .from(integrationKeyPolicyTable)
        .where(policyBinding(auth.tenantId, policyId))
      if (!policy) throw new ApiError(404, "integration key policy not found")
      return tx
        .select(approvalFields)
        .from(integrationKeyApprovalTable)
        .where(approvalPolicyBinding(auth.tenantId, policyId))
        .orderBy(integrationKeyApprovalTable.createdAt, integrationKeyApprovalTable.id)
    })
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const policyId = parseInput(IntegrationPolicyId, params.id)
    const { userId } = await parseBody(request, CreateIntegrationApproval)
    return await createdOnce("integration-key-approvals", request, auth, { policyId, userId }, async () => {
      const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
        const [policy] = await tx
          .select({ enabled: integrationKeyPolicyTable.enabled })
          .from(integrationKeyPolicyTable)
          .where(policyBinding(auth.tenantId, policyId))
          .for("update")
        if (!policy) throw new ApiError(404, "integration key policy not found")
        if (!policy.enabled) throw new ApiError(409, "integration key policy is disabled")
        await assertAssignableHumanUser(auth.tenantId, userId)

        const [approval] = await tx
          .insert(integrationKeyApprovalTable)
          .values({ id: randomUUID(), tenantId: auth.tenantId, policyId, userId })
          .onConflictDoNothing()
          .returning(approvalFields)
        if (!approval) throw new ApiError(409, "user already has an active approval for this policy")
        await recordCredentialChange(auth, request, 201, {
          resource: "integration_key_approval",
          resourceId: approval.id,
          fields: ["userId"],
          details: { policyId },
          after: { enabled: approval.enabled },
        })
        return approval
      })
      return createdResponse(request, data.id, { data }, { "Cache-Control": "no-store" })
    })
  } catch (error) {
    return handleError(error)
  }
}
