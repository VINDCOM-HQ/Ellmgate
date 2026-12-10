import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { requireAuditTrailLicense } from "#lib/server/observability-license.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { auditFingerprintKeyVersions, rotateAuditFingerprintKey } from "#lib/server/audit-fingerprint-keys.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireAuditTrailLicense(auth.tenantId)
    return Response.json({ data: await auditFingerprintKeyVersions(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    if (auth.session) validateCsrf(request, auth.session)
    await requireAuditTrailLicense(auth.tenantId)
    const actor = await resolveAdminActor(auth)
    const version = await rotateAuditFingerprintKey(auth.tenantId, actor.userUuid)
    await recordConsoleChange(auth, request, 201, {
      resource: "audit_fingerprint_key",
      action: "audit_trail.fingerprint_key_rotated",
      fields: ["key"],
      details: { version },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "audit-fingerprint-key")
    return Response.json({ data: { version } }, { status: 201, headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
