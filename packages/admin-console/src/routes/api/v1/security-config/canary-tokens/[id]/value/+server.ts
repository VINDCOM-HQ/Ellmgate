import { requireRole } from "#lib/server/auth.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { createCanarySealer } from "#lib/server/enterprise/hosts/canary-sealer.ts"
import { CANARY_NO_STORE, canaryTokenId } from "#lib/server/canary-token-http.ts"
import { auditLog } from "#lib/server/audit.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const id = canaryTokenId(params.id)
    const policies = await loadSecurityPolicies()
    const value = await policies.revealDecoyCanary(auth.tenantId, id, createCanarySealer())
    if (value === null) throw new ApiError(404, "Canary token not found")
    await auditLog(auth, request, 200, {
      forceLog: true,
      action: "canary_token.reveal",
      resource: "canary_token",
      resourceId: id,
    })
    return Response.json({ data: { value } }, { headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
