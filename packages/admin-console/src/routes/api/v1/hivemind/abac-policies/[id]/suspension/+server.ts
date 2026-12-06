import { auditLog } from "#lib/server/audit.ts"
import { handleError } from "#lib/server/api-utils.ts"
import {
  ABAC_POLICY_NO_STORE,
  abacPolicyAudit,
  abacPolicyBody,
  abacPolicyCaller,
} from "#lib/server/hivemind-abac-policies.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const caller = await abacPolicyCaller(request)
    const policy = await caller.policies.suspend(caller.operator, params.id, await abacPolicyBody(request))
    await auditLog(caller.auth, request, 200, abacPolicyAudit("suspend", policy))
    return Response.json({ data: policy }, { headers: ABAC_POLICY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
