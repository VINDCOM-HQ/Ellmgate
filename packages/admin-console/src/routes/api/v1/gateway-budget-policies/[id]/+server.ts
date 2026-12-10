import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { GATEWAY_BUDGET_READ_PERMISSIONS } from "#lib/access-permissions.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import {
  deleteGatewayBudgetPolicyForAdmin,
  listGatewayBudgetPoliciesForAdmin,
} from "#lib/server/gateway-budget-policy-store.ts"
import { gatewayStoreRefusal } from "#lib/server/gateway-store-refusal.ts"
import type { RequestHandler } from "./$types"

const PolicyId = z.string().uuid()

async function currentPolicy(tenantId: string, id: string): Promise<object | null> {
  if (!PolicyId.safeParse(id).success) return null
  const result = await listGatewayBudgetPoliciesForAdmin({ tenantId, policyId: id })
  return result.ok ? (result.policies[0] ?? null) : null
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, GATEWAY_BUDGET_READ_PERMISSIONS)
    const policyId = parseInput(PolicyId, params.id)
    const result = await listGatewayBudgetPoliciesForAdmin({ tenantId: auth.tenantId, policyId })
    if (!result.ok) throw gatewayStoreRefusal(result.reasonCode)
    const [policy] = result.policies
    if (!policy) throw gatewayStoreRefusal("not_found")
    return Response.json({ data: policy }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_usage")
    const before = await currentPolicy(auth.tenantId, params.id)
    const result = await deleteGatewayBudgetPolicyForAdmin({
      tenantId: auth.tenantId,
      policyId: params.id,
    })
    if (!result.ok) {
      throw gatewayStoreRefusal(result.reasonCode)
    }
    await recordConsoleChange(auth, request, 204, { resourceId: params.id, before, after: null })
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
