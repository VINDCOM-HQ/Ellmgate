import { requireDeviceAuth } from "#lib/server/device-route-auth.ts"
import { assertCallerNotSuspended } from "#lib/server/account-suspension.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { loadPublicKeyInfo } from "#lib/server/config-signing-keys.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireDeviceAuth(request)
    await assertCallerNotSuspended(auth.tenantId, auth.userId, auth.subjectSpace)
    return Response.json({ data: await loadPublicKeyInfo(auth.tenantId) }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
