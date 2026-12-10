import { NetworkProxy } from "@vindcom/platform-core/schemas/network-proxy"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { loadNetworkProxySettings, saveNetworkProxySettings } from "#lib/server/network-proxy-settings.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])
    return Response.json({ data: await loadNetworkProxySettings(auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    if (auth.session) validateCsrf(request, auth.session)
    const update = await parseBody(request, NetworkProxy.Update)
    const actor = await resolveAdminActor(auth)
    const saved = await saveNetworkProxySettings(auth.tenantId, update, actor.userUuid)
    await recordConsoleChange(auth, request, 200, {
      resource: "network_proxy",
      resourceId: auth.tenantId,
      action: "network_proxy.updated",
      before: saved.before,
      after: saved.after,
      fields: saved.credentials === "kept" ? [] : ["credentials"],
      details: { credentials: saved.credentials },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "network-proxy")
    return Response.json({ data: saved.after }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
