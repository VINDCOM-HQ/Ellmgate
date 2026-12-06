import { error, redirect } from "@sveltejs/kit"
import { ApiError } from "#lib/server/api-utils.ts"
import { requireAuth, type AuthContext } from "#lib/server/auth.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { refuseEnterpriseFeature } from "#lib/server/enterprise-page-refusal.ts"
import { decideWikiLayoutAccess, wikiLoginRedirectTarget } from "#lib/server/wiki-layout-access.ts"
import { WIKI_FEATURE, WIKI_FEATURE_LABEL, wikiFeatureAllowed } from "#lib/server/wiki-entitlement.ts"
import { loadWikiHiveMind } from "#lib/server/wiki-route.ts"
import type { LayoutServerLoad } from "./$types"

async function authenticatedViewer(request: Request, url: URL): Promise<AuthContext> {
  try {
    return await requireAuth(request)
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) {
      throw redirect(302, wikiLoginRedirectTarget(url.pathname, url.search))
    }
    if (cause instanceof ApiError) throw error(cause.status, { message: cause.message, code: cause.code })
    throw cause
  }
}

export const load: LayoutServerLoad = async ({ request, url }) => {
  const auth = await authenticatedViewer(request, url)
  const ctx = await getEffectiveLicenseContext(auth.tenantId)
  const access = decideWikiLayoutAccess({ hasSession: true, tenantId: auth.tenantId, features: ctx.features })

  if (access.kind === "redirect_login") {
    throw redirect(302, wikiLoginRedirectTarget(url.pathname, url.search))
  }
  const hiveMind = await loadWikiHiveMind()
  if (access.kind === "deny_entitlement") {
    refuseEnterpriseFeature(ctx.featureAccess[WIKI_FEATURE], WIKI_FEATURE_LABEL)
  }

  const permissionFlags = await getMergedPermissionFlags(auth)

  return {
    tenantId: auth.tenantId,
    isAdmin: permissionFlags.manage_knowledge === true,
    hiveMindEntitled: wikiFeatureAllowed(ctx.features),
    courierConfigured: hiveMind.courier.isConfigured(),
  }
}
