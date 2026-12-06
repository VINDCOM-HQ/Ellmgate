import { auditLog } from "#lib/server/audit.ts"
import { createdResponse, handleError } from "#lib/server/api-utils.ts"
import {
  ABAC_POLICY_NO_STORE,
  abacPolicyAudit,
  abacPolicyBody,
  abacPolicyCaller,
  abacPolicyQuery,
} from "#lib/server/hivemind-abac-policies.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const caller = await abacPolicyCaller(request)
    const data = await caller.policies.find(caller.operator, abacPolicyQuery(url))
    return Response.json({ data, nextCursor: null }, { headers: ABAC_POLICY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const caller = await abacPolicyCaller(request)
    const input = await abacPolicyBody(request)
    return await createdOnce("hivemind.abac-policies", request, caller.auth, input, async () => {
      const { created, policy } = await caller.policies.create(caller.operator, input)
      const status = created ? 201 : 200
      await auditLog(caller.auth, request, status, abacPolicyAudit("create", policy))
      if (created) return createdResponse(request, policy.id, { data: policy }, ABAC_POLICY_NO_STORE)
      return Response.json({ data: policy }, { headers: ABAC_POLICY_NO_STORE })
    })
  } catch (e) {
    return handleError(e)
  }
}
