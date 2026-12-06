import { nowMs } from "@vindcom/admin-console-core/clock"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { ApiError, handleError, parseBody } from "#lib/server/api-utils.ts"
import { allRecentPollersSupportLogging, readGatewayPollers } from "#lib/server/enrollment/gateway-pollers.ts"
import { auditLog } from "#lib/server/audit.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { loadLoggingSettings, saveLoggingSettings } from "#lib/server/logging-settings.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

function auditView(view: LoggingSettings.View) {
  return { level: view.level, components: view.components, debugUntil: view.debugUntil }
}

function changedFields(before: LoggingSettings.View, after: LoggingSettings.View): string[] {
  const level = before.level === after.level ? [] : ["level"]
  const components = LoggingSettings.COMPONENTS.filter(
    (component) => before.components[component] !== after.components[component],
  ).map((component) => `components.${component}`)
  const debugUntil = before.debugUntil === after.debugUntil ? [] : ["debugUntil"]
  return [...level, ...components, ...debugUntil]
}

function requireDebugWindow(update: LoggingSettings.Update, now: number): void {
  if (update.debugUntil === undefined) return
  const issue = LoggingSettings.debugUntilIssue(update.debugUntil, now)
  if (issue) throw validationError("debugUntil", issue)
}

async function requireLoggingCapableGateways(update: LoggingSettings.Update, now: number): Promise<void> {
  if (update.level === null) return
  if (allRecentPollersSupportLogging(await readGatewayPollers(now), now)) return
  throw new ApiError(
    409,
    "A gateway that synced in the last ten minutes does not support console-managed log levels. Update the gateways and try again.",
    "logging_unsupported_by_gateway",
  )
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    return Response.json({ data: await loadLoggingSettings(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    if (auth.session) validateCsrf(request, auth.session)
    const update = await parseBody(request, LoggingSettings.Update)
    const now = nowMs()
    requireDebugWindow(update, now)
    await requireLoggingCapableGateways(update, now)
    const actor = await resolveAdminActor(auth)
    const saved = await saveLoggingSettings(auth.tenantId, update, actor.userUuid)
    await auditLog(auth, request, 200, {
      resource: "logging",
      resourceId: auth.tenantId,
      action: "logging.updated",
      details: {
        changed: changedFields(saved.before, saved.after),
        before: auditView(saved.before),
        after: auditView(saved.after),
      },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "logging")
    return Response.json({ data: saved.after }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
