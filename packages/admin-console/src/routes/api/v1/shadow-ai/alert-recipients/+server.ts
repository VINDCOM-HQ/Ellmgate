import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import {
  canSeeCanaryRecipients,
  recipientListing,
  visibleSecurityRecipients,
} from "#lib/server/canary-email-recipients.ts"
import { mailConfigured } from "#lib/server/email/mail-settings-store.ts"
import { CATALOGUE_NO_STORE } from "#lib/server/shadow-ai-catalogue-http.ts"
import type { RequestHandler } from "./$types"

const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const [configured, candidates, canSee] = await Promise.all([
      mailConfigured(auth.tenantId),
      visibleSecurityRecipients(auth),
      canSeeCanaryRecipients(auth),
    ])
    return Response.json({ data: recipientListing(configured, candidates, canSee) }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
