import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { rotateSiemSigningSecret } from "#lib/server/siem-signing-secret.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import type { RequestHandler } from "./$types"

const bodySchema = z.strictObject({})

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    await requireLicenseFeature(auth.tenantId, "siemExport")
    await parseBody(request, bodySchema)
    const data = await rotateSiemSigningSecret(auth.tenantId)
    await recordConsoleChange(auth, request, 200, {
      resource: "siem_export",
      action: "siem_export.signing_secret.rotated",
      fields: ["signingSecret"],
      details: { rotatedAt: data.rotatedAt },
    })
    return Response.json({ data }, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
