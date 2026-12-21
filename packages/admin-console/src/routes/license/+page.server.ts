import { nowMs } from "@vindcom/admin-console-core/clock"
import { guardPageLoad } from "#lib/server/page-auth.ts"
import type { PageServerLoad, Actions } from "./$types"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { requireRole, requireRoleForAction } from "#lib/server/auth.ts"
import { openTenantCredential, sealTenantCredential } from "#lib/server/tenant-credential-seal.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { clearStoredLicenseState } from "#lib/server/license-activation-state.ts"
import { syncIdentityProviderWithLicence } from "#lib/server/identity-provider-licence-sync.ts"
import { announceLicenseChange } from "#lib/server/license-change.ts"
import {
  resetGettingStartedAfterLicenseDeactivation,
  syncGettingStartedAfterLicenseActivation,
} from "#lib/getting-started/compute-status.ts"
import { resolveUserId } from "#lib/server/chat-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { mapActivationServerStatus } from "#lib/server/license-status-map.ts"
import { logger } from "#lib/server/server-logger.ts"
import { hasStoredLicence, licenseHolderName } from "#lib/license-summary.ts"

async function resolveDbUserId(auth: Awaited<ReturnType<typeof requireRole>>): Promise<string | undefined> {
  try {
    return await resolveUserId(auth)
  } catch {
    return undefined
  }
}

const LICENCE_AUDIT_KEYS = ["tier", "status", "licensed", "expiresAt", "maxSeats"]

const LICENCE_KEY_FIELDS = ["licenseKey"]

const LICENCE_AND_API_KEY_FIELDS = ["licenseKey", "tenantApiKey"]

type LicenceChange = {
  readonly action: string
  readonly before: Record<string, unknown> | null
  readonly after: Record<string, unknown> | null
  readonly fields: readonly string[]
  readonly details?: Record<string, unknown>
}

async function readLicenceAuditState(tenantId: string): Promise<Record<string, unknown> | null> {
  try {
    const context = await getEffectiveLicenseContext(tenantId)
    return {
      tier: context.tier,
      status: context.status,
      licensed: context.licensed,
      expiresAt: context.expiresAt?.toISOString() ?? null,
    }
  } catch {
    return null
  }
}

async function recordLicenceChange(
  auth: Awaited<ReturnType<typeof requireRole>>,
  request: Request,
  change: LicenceChange,
): Promise<void> {
  await recordConsoleChange(auth, request, 200, {
    resource: "license",
    resourceId: auth.tenantId,
    action: change.action,
    before: change.before,
    after: change.after,
    keys: LICENCE_AUDIT_KEYS,
    fields: change.fields,
    details: change.details,
  })
}

async function syncGettingStartedForLicenseChange(
  tenantId: string,
  auth: Awaited<ReturnType<typeof requireRole>>,
  mode: "activated" | "deactivated",
): Promise<void> {
  const dbUserId = await resolveDbUserId(auth)
  if (mode === "deactivated") {
    await resetGettingStartedAfterLicenseDeactivation(tenantId, dbUserId)
    return
  }
  await syncGettingStartedAfterLicenseActivation(tenantId, dbUserId)
}
import {
  activateActivationLicenseKey,
  assertActivationServerUrlAllowed,
  deactivateActivationLicense,
  resolveActivationServerUrl,
  activateCommunityLicense,
  submitEnterpriseLicenseRequest,
} from "#lib/server/activation-client.ts"
import { resolveTenantActivationApiKey } from "#lib/server/activation-provision.ts"
import { activationFailureReply } from "#lib/server/activation-failure.ts"
import { getOrCreateActivationRegistrationToken } from "#lib/server/activation-registration.ts"
import { buildActivationAttributionPayload } from "#lib/server/activation-attribution.ts"
import { env } from "#runtime-env"
import { fail } from "@sveltejs/kit"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import {
  ELLMGATE_SOFTWARE_LICENCE_MODEL,
  loadEllmgateLicenceDocuments,
} from "#lib/server/ellmgate-licence-documents.ts"

function activationUrlValidationFailure(error: unknown) {
  if (!(error instanceof UrlValidation.OutboundUrlError)) throw error
  switch (error.reason) {
    case "https_required":
      return fail(400, { error: "Activation server URL must use HTTPS" })
    case "invalid_url":
      return fail(400, { error: "Invalid activation server URL" })
    default:
      return fail(400, { error: "Activation server URL must not target private networks" })
  }
}

async function persistLicenseActivation(params: {
  tenantId: string
  licenseKey: string
  data: License.ActivationResponse
  tenantApiKey?: string | null
  attribution?: License.ActivationAttributionRecord | null
}) {
  const encryptedKey = await sealTenantCredential(params.licenseKey, {
    tenantId: params.tenantId,
    field: "license_key",
  })
  const updates: {
    licenseKeyEnc: string
    licenseTier: License.Tier
    licenseMaxSeats: number
    licenseStatus: ReturnType<typeof mapActivationServerStatus>
    licenseFeatures: License.Features
    licenseExpiresAt: Date | null
    lastLicenseCheckAt: Date
    tenantApiKeyEnc?: string
    licenseActivationContext?: Record<string, unknown>
  } = {
    licenseKeyEnc: encryptedKey,
    licenseTier: params.data.tier,
    licenseMaxSeats: License.UNLIMITED_SEATS,
    licenseStatus: mapActivationServerStatus(params.data.status),
    licenseFeatures: params.data.features,
    licenseExpiresAt: params.data.expiresAt ? new Date(params.data.expiresAt) : null,
    lastLicenseCheckAt: new Date(nowMs()),
  }

  if (params.tenantApiKey) {
    updates.tenantApiKeyEnc = await sealTenantCredential(params.tenantApiKey, {
      tenantId: params.tenantId,
      field: "tenant_api_key",
    })
  }

  const attribution = params.attribution ?? params.data.attribution
  if (attribution) {
    updates.licenseActivationContext = { ...attribution }
  }

  await db().update(tenantTable).set(updates).where(eq(tenantTable.id, params.tenantId))
  await syncIdentityProviderWithLicence()
  await announceLicenseChange(params.tenantId)
}

const DEACTIVATION_REASON = "Voluntary deactivation from admin console"

async function notifyActivationServerOfDeactivation(
  tenantId: string,
  tenantApiKeyEnc: string | null,
): Promise<boolean> {
  const activationServerUrl = resolveActivationServerUrl()
  if (!activationServerUrl || !tenantApiKeyEnc) return false
  const tenantApiKey = await openTenantCredential(tenantApiKeyEnc, { tenantId, field: "tenant_api_key" }).catch(
    () => null,
  )
  if (!tenantApiKey) {
    logger.warn("licence deactivation not sent: tenant activation credential unavailable", { tenantId })
    return false
  }
  const result = await deactivateActivationLicense({ activationServerUrl, tenantApiKey, reason: DEACTIVATION_REASON })
  if (!result.notified) {
    logger.warn("activation server did not confirm licence deactivation", { tenantId, status: result.status })
  }
  return result.notified
}

const CREDENTIALS_UNAVAILABLE = { status: 400, error: "Activation credentials are unavailable. Try again later." }

function activationFailure(error: unknown, fallback = { status: 502, error: "Activation failed. Try again later." }) {
  const reply = activationFailureReply(error, fallback)
  return fail(reply.status, { error: reply.error })
}

async function readLicenceHolder(tenantId: string): Promise<string | null> {
  try {
    const [tenant] = await db()
      .select({ name: tenantTable.name, activationContext: tenantTable.licenseActivationContext })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)
    return licenseHolderName(tenant?.activationContext, tenant?.name)
  } catch (error) {
    logger.warn("licence holder name unavailable", { tenantId, error: error instanceof Error ? error.name : "unknown" })
    return null
  }
}

export const load: PageServerLoad = async ({ request, url }) => {
  const auth = await guardPageLoad(url, () => requireRole(request, ["manage_platform", "view_configuration"]))

  const licenseCtx = await getEffectiveLicenseContext(auth.tenantId)
  const activationServerUrl = resolveActivationServerUrl()
  const softwareLicenceDocuments = await loadEllmgateLicenceDocuments()
  const licensedTo = hasStoredLicence(licenseCtx) ? await readLicenceHolder(auth.tenantId) : null

  return {
    softwareLicence: {
      model: ELLMGATE_SOFTWARE_LICENCE_MODEL,
      documents: softwareLicenceDocuments.map(({ id, title, shortTitle, filename, publicPath, summary, markdown }) => ({
        id,
        title,
        shortTitle,
        filename,
        publicPath,
        summary,
        markdown,
      })),
    },
    license: {
      tier: licenseCtx.tier,
      licensed: licenseCtx.licensed,
      status: licenseCtx.status,
      expiresAt: licenseCtx.expiresAt?.toISOString() ?? null,
      licensedTo,
      features: licenseCtx.features,
      featureAccess: licenseCtx.featureAccess,
      featureCatalog: License.FEATURE_CATALOG,
      lastCheckAt: licenseCtx.lastCheckAt?.toISOString() ?? null,
      gracePeriodUntil: licenseCtx.gracePeriodUntil?.toISOString() ?? null,
      activationServerConfigured: !!activationServerUrl,
      activationServerUrl,
      enforced: licenseCtx.enforced,
    },
  }
}

export const actions: Actions = {
  activateCommunity: async ({ request }) => {
    const authResult = await requireRoleForAction(request, "manage_platform")
    if ("failure" in authResult) return authResult.failure
    const auth = authResult.auth
    const formData = await request.formData()
    const activationServerUrl = resolveActivationServerUrl()

    if (!activationServerUrl) {
      return fail(400, {
        error: "Activation server is not configured. Set ACTIVATION_SERVER_URL on the admin console.",
      })
    }

    try {
      assertActivationServerUrlAllowed(activationServerUrl)
    } catch (error) {
      return activationUrlValidationFailure(error)
    }

    const [tenant] = await db()
      .select({ name: tenantTable.name })
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1)

    if (!tenant) {
      return fail(404, { error: "Tenant not found" })
    }

    if (!auth.email) {
      return fail(400, { error: "Admin email is required to activate a license" })
    }

    const attributionPayload = buildActivationAttributionPayload(request, {
      email: auth.email,
      companyName: tenant.name,
      fallbackAdminConsoleUrl: env().ADMIN_CONSOLE_URL,
    })

    let registrationToken: string
    try {
      registrationToken = await getOrCreateActivationRegistrationToken(auth.tenantId)
    } catch (error) {
      return activationFailure(error, CREDENTIALS_UNAVAILABLE)
    }

    const licenceBefore = await readLicenceAuditState(auth.tenantId)
    let data: License.CommunityActivateResponse
    try {
      data = await activateCommunityLicense({
        activationServerUrl,
        tenantId: auth.tenantId,
        tenantName: tenant.name,
        registrationToken,
        registrantEmail: attributionPayload.registrantEmail,
        adminConsoleIp: attributionPayload.adminConsoleIp,
        adminConsoleUrl: attributionPayload.adminConsoleUrl,
        adminConsoleVersion: attributionPayload.adminConsoleVersion,
      })
    } catch (error) {
      return activationFailure(error, { status: 502, error: "Community activation failed. Try again later." })
    }

    await persistLicenseActivation({
      tenantId: auth.tenantId,
      licenseKey: data.licenseKey,
      data,
      tenantApiKey: data.tenantApiKey,
      attribution: data.attribution,
    })

    await syncGettingStartedForLicenseChange(auth.tenantId, auth, "activated")

    await recordLicenceChange(auth, request, {
      action: "license.activate_community",
      before: licenceBefore,
      after: {
        tier: data.tier,
        status: data.status,
        licensed: true,
        expiresAt: data.expiresAt,
        maxSeats: data.maxSeats ?? null,
      },
      fields: data.tenantApiKey ? LICENCE_AND_API_KEY_FIELDS : LICENCE_KEY_FIELDS,
    })

    return { success: true, tier: data.tier, community: true }
  },

  activate: async ({ request }) => {
    const authResult = await requireRoleForAction(request, "manage_platform")
    if ("failure" in authResult) return authResult.failure
    const auth = authResult.auth
    const formData = await request.formData()
    const licenseKey = formData.get("licenseKey")?.toString().trim()
    const activationServerUrl = resolveActivationServerUrl()

    if (!licenseKey) {
      return fail(400, { error: "License key is required" })
    }

    if (!activationServerUrl) {
      return fail(400, {
        error: "Activation server is not configured. Set ACTIVATION_SERVER_URL on the admin console.",
      })
    }

    try {
      assertActivationServerUrlAllowed(activationServerUrl)
    } catch (error) {
      return activationUrlValidationFailure(error)
    }

    const [tenant] = await db()
      .select({ name: tenantTable.name })
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1)

    if (!tenant) {
      return fail(404, { error: "Tenant not found" })
    }

    if (!auth.email) {
      return fail(400, { error: "Admin email is required to activate a license" })
    }

    const attributionPayload = buildActivationAttributionPayload(request, {
      email: auth.email,
      companyName: tenant.name,
      fallbackAdminConsoleUrl: env().ADMIN_CONSOLE_URL,
    })

    let apiKey: string
    try {
      const credentials = await resolveTenantActivationApiKey({
        tenantId: auth.tenantId,
        tenantName: tenant.name,
        activationServerUrl,
      })
      apiKey = credentials.apiKey
    } catch (error) {
      return activationFailure(error, CREDENTIALS_UNAVAILABLE)
    }

    const licenceBefore = await readLicenceAuditState(auth.tenantId)
    let data: License.ActivationResponse
    try {
      data = await activateActivationLicenseKey({
        activationServerUrl,
        tenantApiKey: apiKey,
        request: {
          licenseKey,
          registrantEmail: attributionPayload.registrantEmail,
          companyName: attributionPayload.companyName,
          adminConsoleIp: attributionPayload.adminConsoleIp,
          adminConsoleUrl: attributionPayload.adminConsoleUrl,
          adminConsoleVersion: attributionPayload.adminConsoleVersion,
        },
      })
    } catch (error) {
      return activationFailure(error)
    }

    if (data.tenantId !== auth.tenantId) {
      logger.warn("licence activation refused: activation server bound the licence to another tenant", {
        tenantId: auth.tenantId,
      })
      return fail(409, { error: "This licence key belongs to a different deployment and was not activated." })
    }

    await persistLicenseActivation({
      tenantId: auth.tenantId,
      licenseKey,
      data,
      attribution: data.attribution,
    })

    await syncGettingStartedForLicenseChange(auth.tenantId, auth, "activated")
    await recordLicenceChange(auth, request, {
      action: "license.activate",
      before: licenceBefore,
      after: {
        tier: data.tier,
        status: data.status,
        licensed: true,
        expiresAt: data.expiresAt,
        maxSeats: data.maxSeats ?? null,
      },
      fields: LICENCE_KEY_FIELDS,
    })

    return { success: true, tier: data.tier }
  },

  requestEnterprise: async ({ request }) => {
    const authResult = await requireRoleForAction(request, "manage_platform")
    if ("failure" in authResult) return authResult.failure
    const auth = authResult.auth
    const formData = await request.formData()
    const activationServerUrl = resolveActivationServerUrl()
    const notes = formData.get("notes")?.toString()?.trim() || undefined

    if (!activationServerUrl) {
      return fail(400, {
        error: "Activation server is not configured. Set ACTIVATION_SERVER_URL on the admin console.",
      })
    }

    try {
      assertActivationServerUrlAllowed(activationServerUrl)
    } catch (error) {
      return activationUrlValidationFailure(error)
    }

    const [tenant] = await db()
      .select({ name: tenantTable.name })
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1)

    if (!tenant) {
      return fail(404, { error: "Tenant not found" })
    }

    if (!auth.email) {
      return fail(400, { error: "Admin email is required to request an enterprise license" })
    }

    const attributionPayload = buildActivationAttributionPayload(request, {
      email: auth.email,
      companyName: tenant.name,
      fallbackAdminConsoleUrl: env().ADMIN_CONSOLE_URL,
    })

    let registrationToken: string
    try {
      registrationToken = await getOrCreateActivationRegistrationToken(auth.tenantId)
    } catch (error) {
      return activationFailure(error, CREDENTIALS_UNAVAILABLE)
    }

    try {
      const data = await submitEnterpriseLicenseRequest({
        activationServerUrl,
        payload: {
          tenantId: auth.tenantId,
          tenantName: tenant.name,
          registrationToken,
          registrantEmail: attributionPayload.registrantEmail,
          adminConsoleIp: attributionPayload.adminConsoleIp,
          adminConsoleUrl: attributionPayload.adminConsoleUrl,
          adminConsoleVersion: attributionPayload.adminConsoleVersion,
          notes,
        },
      })

      await recordConsoleChange(auth, request, 200, {
        resource: "license",
        resourceId: auth.tenantId,
        action: "license.request_enterprise",
        fields: [],
        details: { requestId: data.requestId, notesProvided: notes !== undefined },
      })

      return {
        success: true,
        enterpriseRequest: true,
        requestId: data.requestId,
      }
    } catch (error) {
      return activationFailure(error, { status: 502, error: "The Enterprise licence request failed. Try again later." })
    }
  },

  deactivate: async ({ request }) => {
    const authResult = await requireRoleForAction(request, "manage_platform")
    if ("failure" in authResult) return authResult.failure
    const auth = authResult.auth
    const licenceBefore = await readLicenceAuditState(auth.tenantId)

    const [tenant] = await db()
      .select({ tenantApiKeyEnc: tenantTable.tenantApiKeyEnc })
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1)

    const activationServerNotified = await notifyActivationServerOfDeactivation(
      auth.tenantId,
      tenant?.tenantApiKeyEnc ?? null,
    )

    await clearStoredLicenseState(auth.tenantId)
    await syncGettingStartedForLicenseChange(auth.tenantId, auth, "deactivated")

    await recordLicenceChange(auth, request, {
      action: "license.deactivate",
      before: licenceBefore,
      after: await readLicenceAuditState(auth.tenantId),
      fields: LICENCE_AND_API_KEY_FIELDS,
      details: { activationServerNotified },
    })

    return { success: true, deactivated: true }
  },
}
