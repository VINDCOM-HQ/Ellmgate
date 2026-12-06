import { requireDeviceCaller, withEnrollmentHeaders } from "#lib/server/device-caller.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { bundledPackBytes, servePack } from "#lib/server/web-category-pack-serve.ts"
import { tenantThreatFeedPackBytes } from "#lib/server/web-threat-feeds/runtime.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const caller = await requireDeviceCaller(request, "packs")
    if (caller.kind === "respond") return withNoStore(caller.response)
    const { auth, enrollment } = caller
    const pack = await servePack(params.sha256, [
      bundledPackBytes,
      (sha256) => tenantThreatFeedPackBytes(auth.tenantId, sha256),
    ])
    return withEnrollmentHeaders(pack, enrollment)
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
