import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { CANARY_NO_STORE } from "#lib/server/canary-token-http.ts"
import {
  canSeeCanaryRecipients,
  recipientListing,
  visibleSecurityRecipients,
} from "#lib/server/canary-email-recipients.ts"
import { mailConfigured } from "#lib/server/email/mail-settings-store.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    const [configured, candidates, canSee] = await Promise.all([
      mailConfigured(auth.tenantId),
      visibleSecurityRecipients(auth),
      canSeeCanaryRecipients(auth),
    ])
    return Response.json({ data: recipientListing(configured, candidates, canSee) }, { headers: CANARY_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
