import { CanarySettings } from "@vindcom/platform-core/schemas/canary-settings"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { CANARY_NO_STORE, canarySettingsAuditView } from "#lib/server/canary-token-http.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { auditLog } from "#lib/server/audit.ts"
import { assertCanaryEmailUpdate, canSeeCanaryRecipients } from "#lib/server/canary-email-recipients.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const [settings, canSee] = await Promise.all([policies.canarySettings(auth.tenantId), canSeeCanaryRecipients(auth)])
    return Response.json({ data: CanarySettings.view(settings, canSee) }, { headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const body = await parseBody(request, CanarySettings.Update)
    await assertCanaryEmailUpdate(auth, body)
    const change = await policies.updateCanarySettings(auth.tenantId, body, await resolveActorUserId(auth))
    await auditLog(auth, request, 200, {
      action: "canary_token.settings_update",
      resource: "canary_settings",
      details: { before: canarySettingsAuditView(change.before), after: canarySettingsAuditView(change.after) },
    })
    return Response.json({ data: change.after }, { headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
