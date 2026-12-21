import { and, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { integrationKeyApprovalTable } from "#schema"
import { ApiError, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireRole } from "#lib/server/auth.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import {
  approvalFields,
  approvalPolicyBinding,
  DisableIntegrationGrant,
  IntegrationApprovalId,
  IntegrationPolicyId,
} from "../../../contracts"
import type { RequestHandler } from "./$types"

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const policyId = parseInput(IntegrationPolicyId, params.id)
    const id = parseInput(IntegrationApprovalId, params.approvalId)
    await parseBody(request, DisableIntegrationGrant)
    const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const binding = and(approvalPolicyBinding(auth.tenantId, policyId), eq(integrationKeyApprovalTable.id, id))
      const [current] = await tx.select(approvalFields).from(integrationKeyApprovalTable).where(binding).for("update")
      if (!current) throw new ApiError(404, "integration key approval not found")
      if (!current.enabled) return current

      const [updated] = await tx
        .update(integrationKeyApprovalTable)
        .set({ enabled: false })
        .where(binding)
        .returning(approvalFields)
      if (!updated) throw new Error("integration key approval update returned no row")
      await recordCredentialChange(auth, request, 200, {
        resource: "integration_key_approval",
        resourceId: id,
        action: "integration_key_approval.disable",
        details: { policyId },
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
