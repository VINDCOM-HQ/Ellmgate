import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { resolveWebAccessPolicy } from "#lib/server/web-access-policy.ts"
import { loadWebCategoryBundle } from "#lib/server/web-category-bundle.ts"
import { DomainTestRequest, targetHost, testDomain } from "#lib/server/web-domain-test.ts"
import { activeThreatFeedPack } from "#lib/server/web-threat-feeds/runtime.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const NO_STORE = { "Cache-Control": "no-store" }

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, DomainTestRequest)
    const host = targetHost(body.target)
    if (host === null) throw validationError("target", "Enter a host name such as example.com, or a full URL")
    const [policy, bundle, threatFeed] = await Promise.all([
      resolveWebAccessPolicy(auth.tenantId),
      loadWebCategoryBundle(),
      activeThreatFeedPack(auth.tenantId),
    ])
    const result = testDomain(
      {
        policy,
        pack: bundle.bundled.pack,
        packVersion: bundle.bundled.manifest.version,
        safetyNet: bundle.safetyNet,
        threatFeed,
      },
      host,
    )
    return Response.json({ data: result }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
