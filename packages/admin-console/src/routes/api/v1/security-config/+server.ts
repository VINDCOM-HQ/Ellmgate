import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { SecurityConfig } from "@vindcom/platform-core/schemas/security-config"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"
import { createSecurityPoliciesHost } from "#lib/server/enterprise/hosts/security-policies-host.ts"
import { recordAuditEntryChange } from "#lib/server/console-change.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    const license = await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const data = await policies.getConfig(
      { tenantId: auth.tenantId, licence: { features: license.features } },
      createSecurityPoliciesHost(),
    )
    return Response.json({ data })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const license = await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const policies = await loadSecurityPolicies()
    const update = await parseBody(request, SecurityConfig.Update)
    const data = await policies.updateConfig(
      {
        tenantId: auth.tenantId,
        licence: { features: license.features },
        update,
        audit: (entry) => recordAuditEntryChange(auth, request, 200, entry),
      },
      createSecurityPoliciesHost(),
    )
    return Response.json({ data })
  } catch (e) {
    return handleError(e)
  }
}
