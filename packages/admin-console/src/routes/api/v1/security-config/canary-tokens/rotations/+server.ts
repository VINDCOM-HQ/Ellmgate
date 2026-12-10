import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { createCanarySealer } from "#lib/server/enterprise/hosts/canary-sealer.ts"
import { CANARY_NO_STORE } from "#lib/server/canary-token-http.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const token = await policies.rotateSystemCanary(auth.tenantId, createCanarySealer())
    await recordConsoleChange(auth, request, 201, {
      action: "canary_token.rotate",
      resource: "canary_token",
      resourceId: token.id,
      before: null,
      after: token,
      fields: ["tokenValue"],
      details: { kind: "system" },
    })
    return Response.json({ data: token }, { status: 201, headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
