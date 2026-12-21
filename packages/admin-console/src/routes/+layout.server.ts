import { nowMs } from "@vindcom/admin-console-core/clock"
import { redirect } from "@sveltejs/kit"
import { isSecureCookies, cookieSameSite } from "#runtime-env"
import { PasswordChangeGate } from "#lib/server/password-change-gate.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { db } from "#db"
import { systemVersionTable, updateDismissedTable, userTable } from "#schema"
import { eq } from "drizzle-orm"
import { resolveAuthMode, ssoEnvConfigured } from "#lib/server/auth-mode.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { setupCompletedFor } from "#lib/server/first-run-setup.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { sessionAuthContext } from "#lib/server/session-auth-context.ts"
import { sessionForAuthMode } from "#lib/server/session-auth-mode.ts"
import { ensureCsrfCookie } from "#lib/server/csrf-cookie-sync.ts"
import { sessionCookieName, clearAuthCookies } from "#lib/server/session-cookies.ts"
import { filterUpdates } from "#lib/version-checker.ts"
import { resolveAdminConsoleVersion } from "#lib/server/activation-console-version.ts"
import { allowsLegacyCommunityReleaseDiscovery, readDeploymentReleaseCatalog, readPublicReleaseVersions } from "#lib/server/release-catalog-service.ts"
import { installedServerVersions, releaseUpdateNotices, releaseVersionUpdateNotices } from "#lib/server/release-update-notices.ts"
import type { UpdateNotice } from "#lib/update-notice.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import { consolePageAllowed } from "#lib/console-page-access.ts"
import type { LayoutServerLoad } from "./$types"

const ADMIN_CONSOLE_VERSION = resolveAdminConsoleVersion()

interface UpdateCache {
  data: UpdateNotice[]
  dismissed: Array<{ component: string; version: string }>
  tenantId: string
  includeLegacy: boolean
  fetchedAt: number
}

let updateCache: UpdateCache | null = null
const UPDATE_CACHE_TTL_MS = 30_000

async function getNoticeInputs(tenantId: string, includeLegacy: boolean): Promise<UpdateCache> {
  if (updateCache && updateCache.tenantId === tenantId && updateCache.includeLegacy === includeLegacy && Date.now() - updateCache.fetchedAt < UPDATE_CACHE_TTL_MS) {
    return updateCache
  }

  try {
    const versionRows = includeLegacy ? await db()
      .select({
        tuiLatestVersion: systemVersionTable.tuiLatestVersion,
        tuiReleaseUrl: systemVersionTable.tuiReleaseUrl,
      })
      .from(systemVersionTable)
      .limit(1) : []

    const row = versionRows[0]

    const dismissedRows = await db()
      .select({
        component: updateDismissedTable.component,
        version: updateDismissedTable.version,
      })
      .from(updateDismissedTable)
      .where(eq(updateDismissedTable.tenantId, tenantId))

    const updates = filterUpdates({
      tuiLatestVersion: row?.tuiLatestVersion ?? null,
      tuiReleaseUrl: row?.tuiReleaseUrl ?? null,
      adminConsoleLatestVersion: null,
      runningAdminConsoleVersion: ADMIN_CONSOLE_VERSION,
      dismissedEntries: dismissedRows,
    })

    updateCache = { data: updates, dismissed: dismissedRows, tenantId, includeLegacy, fetchedAt: Date.now() }
    return updateCache
  } catch {
    return { data: [], dismissed: [], tenantId, includeLegacy, fetchedAt: Date.now() }
  }
}

async function getUpdatesForTenant(tenantId: string): Promise<UpdateNotice[]> {
  const [legacy, catalog] = await Promise.all([
    allowsLegacyCommunityReleaseDiscovery().then((allowed) => getNoticeInputs(tenantId, allowed)),
    readDeploymentReleaseCatalog(tenantId).catch(() => null),
  ])
  const installed = installedServerVersions()
  if (catalog) return releaseUpdateNotices(catalog, installed, legacy.dismissed)

  const upstream = readPublicReleaseVersions(tenantId)
  return upstream ? releaseVersionUpdateNotices(upstream, installed, legacy.dismissed) : legacy.data
}

export const load: LayoutServerLoad = async ({ cookies, url }) => {
  const colorMode = cookies.get("__color_mode") ?? "system"
  cookies.set("__color_mode", colorMode, {
    path: "/",
    httpOnly: false,
    secure: isSecureCookies(),
    sameSite: cookieSameSite(),
    maxAge: 60 * 60 * 24 * 365,
  })

  const sessionId = cookies.get(sessionCookieName())
  let authenticated = false
  let tenantId: string | null = null
  let sessionTimeouts: { idleMs: number; absoluteMs: number } | null = null
  let csrfToken: string | null = null
  let passwordChangeRequired = false

  if (sessionId) {
    try {
      const session = await sessionForAuthMode(await SessionStore.get(sessionId))
      if (session) {
        authenticated = true
        passwordChangeRequired = session.passwordChangeRequired === true
        tenantId = session.tenantId
        csrfToken = session.csrfToken
        ensureCsrfCookie(cookies, session)

        sessionTimeouts = {
          idleMs: session.idleTimeoutMs,
          absoluteMs: session.absoluteTimeoutMs,
        }
      } else {
        clearAuthCookies(cookies)
      }
    } catch {
      clearAuthCookies(cookies)
    }
  }

  const forcedChangeTarget = passwordChangeRequired ? PasswordChangeGate.pageRedirect(url.pathname) : null
  if (forcedChangeTarget) throw redirect(303, forcedChangeTarget)

  let ssoConfig: {
    idpType: string
    clientId: string
    authorizationEndpoint: string
    endSessionEndpoint: string | null
    scopes: string
  } | null = null

  if ((url.pathname === "/login" || url.pathname.startsWith("/auth/")) && ssoEnvConfigured()) {
    try {
      const oidc = await loadEnterpriseOidcLogin()
      ssoConfig = await oidc.getAuthorizeConfig(IdentityProviderStore.ssoEnv())
    } catch {
      ssoConfig = null
    }
  }

  let permissionFlags: Record<string, boolean> = {}
  let gettingStarted: {
    tasks: Array<{
      id: string
      title: string
      description: string
      href: string
      required: boolean
      status: "complete" | "pending"
    }>
    summary: {
      total: number
      complete: number
      requiredTotal: number
      requiredComplete: number
    }
    setupComplete: boolean
    userState: {
      checklistDismissed: boolean
    }
  } | null = null
  let consoleUser: { email: string; displayName: string } | null = null
  let isOwner = false
  let rlsBypass: { active: boolean; expiresAt: string | null } = { active: false, expiresAt: null }

  if (authenticated && sessionId && !passwordChangeRequired) {
    try {
      const session = await SessionStore.get(sessionId)
      if (session) {
        const { getMergedPermissionFlags } = await import("#lib/server/department-auth.ts")
        const { computeGettingStartedStatus } = await import("#lib/getting-started/compute-status.ts")
        const { resolveUserId } = await import("#lib/server/chat-utils.ts")
        const auth = sessionAuthContext(session)
        permissionFlags = await getMergedPermissionFlags(auth)
        const dbUserId = await resolveUserId(auth)
        gettingStarted = await computeGettingStartedStatus(session.tenantId, permissionFlags, { dbUserId })
        consoleUser = { email: session.email, displayName: session.displayName }
        if (dbUserId) {
          const [ownerRow] = await db()
            .select({ isOwner: userTable.isOwner })
            .from(userTable)
            .where(eq(userTable.id, dbUserId))
            .limit(1)
          isOwner = ownerRow?.isOwner ?? false
        }
        const until = session.rlsBypassUntil
        rlsBypass =
          typeof until === "number" && nowMs() < until
            ? { active: true, expiresAt: HouseTimestamp.of(until) }
            : { active: false, expiresAt: null }
      }
    } catch {
      permissionFlags = {}
      gettingStarted = null
      consoleUser = null
    }
  }

  let updates: UpdateNotice[] = []
  if (tenantId && permissionFlags.manage_platform === true) {
    try {
      updates = await getUpdatesForTenant(tenantId)
    } catch {}
  }

  let consoleAssistantLicensed = false
  const sidebarCollapsed = cookies.get("__sidebar_collapsed") === "1"
  let licenseTier: License.Tier = License.DEFAULT_TIER
  let licenseActivated = false
  let licenseEnforced = false
  let licenseFeatureAccess: Record<string, "available" | "needs_community" | "needs_enterprise" | "unavailable"> = {}

  if (authenticated && tenantId) {
    try {
      const { getEffectiveLicenseContext, hasLicenseFeature } = await import("#lib/server/license-features.ts")
      const licenseCtx = await getEffectiveLicenseContext(tenantId)
      consoleAssistantLicensed = hasLicenseFeature(licenseCtx, "consoleAssistant")
      licenseTier = licenseCtx.tier
      licenseActivated = licenseCtx.licensed
      licenseEnforced = licenseCtx.enforced
      licenseFeatureAccess = licenseCtx.featureAccess
    } catch {
      consoleAssistantLicensed = false
    }
  }

  const pageAccessDenied = authenticated && consoleUser !== null && !consolePageAllowed(url.pathname, permissionFlags)

  const authMode = resolveAuthMode()
  const setupCompleted = await setupCompletedFor(authenticated)

  return {
    branding: {
      appName: "Ellmgate Admin Console",
      appShortName: "Ellmgate",
      appDescription: "Admin Console",
      themeColor: "#080c14",
      logoLight: "/assets/branding/logo-light.png",
      logoDark: "/assets/branding/logo-dark.png",
      logoCollapsed: "/assets/branding/logo-mark-collapsed.png",
      favicon: "/assets/branding/favicon.ico",
    },
    ssoConfigured: ssoEnvConfigured(),
    authMode,
    setupCompleted,
    authenticated,
    passwordChangeRequired,
    sidebarCollapsed,
    csrfToken,
    tenantId,
    updates,
    ssoConfig,
    sessionTimeouts,
    permissionFlags,
    pageAccessDenied,
    gettingStarted,
    consoleUser,
    isOwner,
    rlsBypass,
    consoleAssistantLicensed,
    licenseTier,
    licenseActivated,
    licenseEnforced,
    licenseFeatureAccess,
  }
}
