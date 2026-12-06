import { auditLog } from "#lib/server/audit.ts"
import { handleError } from "#lib/server/api-utils.ts"
import {
  ABAC_POLICY_NO_STORE,
  abacPolicyAudit,
  abacPolicyBody,
  abacPolicyCaller,
} from "#lib/server/hivemind-abac-policies.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const caller = await abacPolicyCaller(request)
    const data = await caller.policies.get(caller.operator, params.id)
    return Response.json({ data }, { headers: ABAC_POLICY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const caller = await abacPolicyCaller(request)
    const policy = await caller.policies.update(caller.operator, params.id, await abacPolicyBody(request))
    await auditLog(caller.auth, request, 200, abacPolicyAudit("update", policy))
    return Response.json({ data: policy }, { headers: ABAC_POLICY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
