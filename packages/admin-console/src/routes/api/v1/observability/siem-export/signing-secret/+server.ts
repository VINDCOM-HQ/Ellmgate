import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { siemSigningSecretStatus } from "#lib/server/siem-signing-secret.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    await requireLicenseFeature(auth.tenantId, "siemExport")
    const data = await siemSigningSecretStatus(auth.tenantId)
    return Response.json({ data }, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
