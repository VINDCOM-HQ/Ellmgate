import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { createCanaryWebhookSealer } from "#lib/server/enterprise/hosts/canary-webhook-sealer.ts"
import { CANARY_NO_STORE } from "#lib/server/canary-token-http.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const rotation = await policies.rotateCanaryWebhookSecret(
      auth.tenantId,
      createCanaryWebhookSealer(),
      await resolveActorUserId(auth),
    )
    await recordConsoleChange(auth, request, 201, {
      action: "canary_token.webhook_secret_rotate",
      resource: "canary_settings",
      fields: ["webhookSecret"],
      details: { rotatedAt: rotation.rotatedAt },
    })
    return Response.json({ data: rotation }, { status: 201, headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
