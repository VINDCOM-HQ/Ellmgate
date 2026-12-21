import {
  MAX_SIGNED_RELEASE_CATALOG_BYTES,
  ReleaseChannel,
  ReleaseVersions,
  type ReleaseCatalog,
} from "@vindcom/platform-core/version/release-catalog"
import { ProductVersion } from "@vindcom/platform-core/version/product-version"
import { findDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { getEffectiveLicense } from "#lib/server/license-enforcement.ts"
import { logger } from "#lib/server/server-logger.ts"
import { readCappedResponseText } from "#lib/server/capped-response-text.ts"
import { fetchCommunityReleaseCatalog } from "./community-release-catalog"
import { loadOptionalEnterpriseReleaseCatalog } from "./enterprise/loaders/release-catalog"
import { parseReleaseCatalogKeys, verifyReleaseCatalog } from "./release-catalog-signature"
import { readCurrentReleaseCatalog, storeReleaseCatalog } from "./release-catalog-store"

const FETCH_TIMEOUT_MS = 10_000
const PUBLIC_VERSIONS_MAX_BYTES = 4096
const PUBLIC_VERSIONS_TTL_MS = 13 * 60 * 60 * 1000

let publicVersions: { tenantId: string; value: ReleaseVersions; expiresAt: number } | null = null

export function readPublicReleaseVersions(tenantId: string): ReleaseVersions | null {
  if (publicVersions?.tenantId !== tenantId || publicVersions.expiresAt <= Date.now()) return null
  return publicVersions.value
}

export async function parsePublicReleaseVersions(response: Response | null): Promise<ReleaseVersions | null> {
  if (!response) return null

  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  if (!response.ok || type !== "application/json" || Number(response.headers.get("content-length")) > PUBLIC_VERSIONS_MAX_BYTES) {
    await response.body?.cancel()
    return null
  }
  try {
    const text = await readCappedResponseText(response, PUBLIC_VERSIONS_MAX_BYTES)
    if (!text) return null
    const versions = ReleaseVersions.parse(JSON.parse(text))
    return Object.values(versions).every((version) => version === null || ProductVersion.RELEASE_LINE.test(version))
      ? versions
      : null
  } catch {
    return null
  }
}

export async function refreshPublicReleaseVersions(): Promise<void> {
  try {
    const enterprise = await loadOptionalEnterpriseReleaseCatalog()
    const tenant = enterprise?.fetchVersions ? await findDeploymentTenant() : null
    if (!enterprise?.fetchVersions || !tenant || (process.env.UPDATE_CATALOG_CHANNEL ?? "stable") !== "stable") {
      publicVersions = null
      return
    }
    const response = await enterprise.fetchVersions(AbortSignal.timeout(FETCH_TIMEOUT_MS))
    const signedExpiry = Date.parse(response?.headers.get("expires") ?? "")
    const value = await parsePublicReleaseVersions(response)
    const now = Date.now()
    publicVersions = value && signedExpiry > now
      ? { tenantId: tenant.id, value, expiresAt: Math.min(signedExpiry, now + PUBLIC_VERSIONS_TTL_MS) }
      : null
  } catch {
    publicVersions = null
    logger.warn("release versions refresh unavailable")
  }
}

type ReleaseSourceOptions = {
  readonly repo: string
  readonly apiVersion: string
  readonly userAgent: string
}

export async function allowsLegacyCommunityReleaseDiscovery(
  loadEnterprise = loadOptionalEnterpriseReleaseCatalog,
  configuredPublicKeys = process.env.UPDATE_CATALOG_PUBLIC_JWKS,
): Promise<boolean> {
  if (configuredPublicKeys?.trim()) return false
  try {
    return (await loadEnterprise()) === null
  } catch {
    return false
  }
}

async function enterpriseEntitled(tenantId: string): Promise<boolean> {
  const license = await getEffectiveLicense(tenantId)
  return license.tier === "enterprise" && license.licensed && license.status === "active"
}

async function readCatalogResponse(response: Response | null): Promise<string | null> {
  if (!response) return null

  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  if (
    !response.ok || type !== "application/jose" ||
    Number(response.headers.get("content-length")) > MAX_SIGNED_RELEASE_CATALOG_BYTES
  ) {
    await response.body?.cancel()
    return null
  }

  return readCappedResponseText(response, MAX_SIGNED_RELEASE_CATALOG_BYTES)
}

export async function refreshReleaseCatalog(options: ReleaseSourceOptions): Promise<void> {
  try {
    const tenant = await findDeploymentTenant()
    if (!tenant) return

    const enterprise = await loadOptionalEnterpriseReleaseCatalog()
    const channel = enterprise === null
      ? ReleaseChannel.enum.stable
      : ReleaseChannel.parse(process.env.UPDATE_CATALOG_CHANNEL ?? "stable")

    if (enterprise !== null && !await enterpriseEntitled(tenant.id)) return
    const rawKeys = enterprise === null ? process.env.UPDATE_CATALOG_PUBLIC_JWKS : enterprise.publicKeys()
    const keys = parseReleaseCatalogKeys(rawKeys)
    if (!keys) return

    const signed = enterprise === null
      ? await fetchCommunityReleaseCatalog(options)
      : await readCatalogResponse(await enterprise.fetch(channel, AbortSignal.timeout(FETCH_TIMEOUT_MS)))
    if (!signed) return

    const entry = verifyReleaseCatalog(signed.trim(), {
      edition: enterprise === null ? "community" : "enterprise",
      channel,
      keys,
      now: new Date(),
    })
    if (entry !== null) await storeReleaseCatalog(tenant.id, entry, signed.trim())
    else logger.warn("release catalog verification failed")
  } catch {
    logger.warn("release catalog refresh unavailable")
  }
}

export async function readDeploymentReleaseCatalog(tenantId: string): Promise<ReleaseCatalog | null> {
  const deployment = await findDeploymentTenant()
  if (deployment?.id !== tenantId) return null

  const enterprise = await loadOptionalEnterpriseReleaseCatalog()
  if (enterprise !== null && !await enterpriseEntitled(tenantId)) return null
  const keys = parseReleaseCatalogKeys(enterprise === null ? process.env.UPDATE_CATALOG_PUBLIC_JWKS : enterprise.publicKeys())
  if (!keys) return null
  const channel = enterprise === null ? "stable" : ReleaseChannel.parse(process.env.UPDATE_CATALOG_CHANNEL ?? "stable")
  return readCurrentReleaseCatalog(tenantId, enterprise === null ? "community" : "enterprise", channel, keys, new Date())
}
