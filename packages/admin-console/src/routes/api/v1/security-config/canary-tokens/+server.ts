import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { createCanarySealer } from "#lib/server/enterprise/hosts/canary-sealer.ts"
import { CANARY_NO_STORE, CreateDecoyCanary } from "#lib/server/canary-token-http.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const data = await policies.listCanaryTokens(auth.tenantId)
    return Response.json({ data }, { headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const body = await parseBody(request, CreateDecoyCanary)
    const created = await policies.createDecoyCanary(auth.tenantId, body.label, createCanarySealer())
    await recordConsoleChange(auth, request, 201, {
      action: "canary_token.create",
      resource: "canary_token",
      resourceId: created.token.id,
      before: null,
      after: created.token,
      fields: ["tokenValue"],
      details: { kind: "decoy" },
    })
    return Response.json({ data: created }, { status: 201, headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
