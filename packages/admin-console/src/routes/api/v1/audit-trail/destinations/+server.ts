import { z } from "zod"
import { AuditRecording } from "@vindcom/platform-core/schemas/audit-recording"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { readAuditDestinations, replaceAuditDestinations } from "#lib/server/audit-destinations.ts"
import { AUDIT_DESTINATION_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

const NoQuery = z.strictObject({})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, AUDIT_DESTINATION_VIEW_PERMISSIONS)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "auditExport")
    return Response.json({ data: await readAuditDestinations(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PUT: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    if (auth.session) validateCsrf(request, auth.session)
    parseInput(NoQuery, Object.fromEntries(url.searchParams))
    await requireLicenseFeature(auth.tenantId, "auditExport")
    const policy = await parseBody(request, AuditRecording.DestinationPolicy)
    const change = await replaceAuditDestinations(auth.tenantId, policy, await resolveActorUserId(auth))
    await recordConsoleChange(auth, request, 200, {
      resource: "audit_destination",
      action: "update",
      before: change.before,
      after: change.after,
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "audit-destination")
    return Response.json({ data: await readAuditDestinations(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
