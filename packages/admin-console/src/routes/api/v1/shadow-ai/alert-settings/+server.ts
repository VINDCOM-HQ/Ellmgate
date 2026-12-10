import { z } from "zod"
import { ShadowAiAlerts } from "@vindcom/platform-core/schemas/shadow-ai-alerts"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { loadShadowAi } from "#lib/server/enterprise/loaders/shadow-ai.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { assertSecurityEmailChoice, canSeeCanaryRecipients } from "#lib/server/canary-email-recipients.ts"
import { CATALOGUE_NO_STORE, SHADOW_AI_ALERT_RECIPIENT_REFUSED } from "#lib/server/shadow-ai-catalogue-http.ts"
import type { RequestHandler } from "./$types"

const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const shadowAi = await loadShadowAi()
    const [settings, canSee] = await Promise.all([shadowAi.alertSettings(auth.tenantId), canSeeCanaryRecipients(auth)])
    return Response.json({ data: ShadowAiAlerts.view(settings, canSee) }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "shadowAi")
    const body = await parseBody(request, ShadowAiAlerts.Update)
    await assertSecurityEmailChoice(auth, body.email, {
      label: "Shadow AI email",
      refusedCode: SHADOW_AI_ALERT_RECIPIENT_REFUSED,
    })
    const shadowAi = await loadShadowAi()
    const change = await shadowAi.updateAlertSettings(auth.tenantId, body, await resolveActorUserId(auth))
    await recordConsoleChange(auth, request, 200, {
      action: "shadow_ai.alert_settings_update",
      resource: "shadow_ai_alert_settings",
      before: change.before,
      after: change.after,
      details: { emailRecipientCount: change.after.email.recipientUserIds.length },
    })
    return Response.json({ data: ShadowAiAlerts.view(change.after, true) }, { headers: CATALOGUE_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
