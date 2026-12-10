import { requireRole } from "#lib/server/auth.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { CANARY_NO_STORE, canaryTokenId } from "#lib/server/canary-token-http.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import type { RequestHandler } from "./$types"

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const id = canaryTokenId(params.id)
    const policies = await loadSecurityPolicies()
    const before = (await policies.listCanaryTokens(auth.tenantId)).find((token) => token.id === id) ?? null
    const outcome = await policies.deleteCanaryToken(auth.tenantId, id)
    if (outcome === "not_found") throw new ApiError(404, "Canary token not found")
    if (outcome === "active_system") {
      throw new ApiError(409, "The active system token cannot be deleted. Rotate it instead.")
    }
    await recordConsoleChange(auth, request, 200, {
      action: "canary_token.delete",
      resource: "canary_token",
      resourceId: id,
      before,
      after: null,
    })
    return Response.json({ data: { deleted: true } }, { headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
