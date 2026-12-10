import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { loadTrustedCertificates, saveTrustedCertificates } from "#lib/server/network-trust-settings.ts"
import { requireUsableAuthorities } from "#lib/server/trusted-ca-rejection.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    return Response.json({ data: await loadTrustedCertificates(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PUT: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    if (auth.session) validateCsrf(request, auth.session)
    const update = await parseBody(request, TrustedCa.Update)
    const certificates = requireUsableAuthorities(update.certificates)
    const actor = await resolveAdminActor(auth)
    const saved = await saveTrustedCertificates(auth.tenantId, { certificates }, actor.userUuid)
    await recordConsoleChange(auth, request, 200, {
      resource: "trusted_certificates",
      resourceId: auth.tenantId,
      action: "trusted_certificates.updated",
      before: { certificates: saved.before },
      after: {
        certificates: saved.after.certificates.map(
          (certificate) => certificate.summary?.fingerprintSha256 ?? "unreadable",
        ),
      },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "trusted-certificates")
    return Response.json({ data: saved.after }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
