import type { CategoryPack, SafetyNet } from "@ellmgate-ai/web-categories/node"
import type { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import type {
  WebThreatFeedsConsole,
  WebThreatFeedsHost,
} from "@vindcom/platform-core/enterprise-contracts/web-threat-feeds"
import { ApiError } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { consoleUserAgent } from "#lib/server/console-user-agent.ts"
import { errorNameOf } from "#lib/server/enterprise/errors.ts"
import { loadWebThreatFeedsFactory } from "#lib/server/enterprise/loaders/web-threat-feeds.ts"
import { resolveConfiguredIntegrationTenantId } from "#lib/server/integration-access-key.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { logger } from "#lib/server/server-logger.ts"
import { loadWebCategoryBundle } from "#lib/server/web-category-bundle.ts"

export type ThreatFeedsConsole = WebThreatFeedsConsole<CategoryPack>

export const THREAT_FEED_UNAVAILABLE_MESSAGE = "Web threat feed state is temporarily unavailable"

function unavailable(event: string, error: unknown): ApiError {
  logger.error(event, { error: error })
  return new ApiError(503, THREAT_FEED_UNAVAILABLE_MESSAGE)
}

export async function threatFeedsLicensed(tenantId: string): Promise<boolean> {
  try {
    return hasLicenseFeature(await getEffectiveLicenseContext(tenantId), "webThreatFeeds")
  } catch (error) {
    throw unavailable("threat feed licence lookup failed", error)
  }
}

export const webThreatFeedsHost: WebThreatFeedsHost<SafetyNet> = {
  logger,
  userAgent: consoleUserAgent("Threat-Feed"),
  safetyNet: async () => (await loadWebCategoryBundle()).safetyNet,
  licensed: threatFeedsLicensed,
  publishConfigChanged: (tenantId) => ConfigPublisher.publishConfigChanged(tenantId, "web-search"),
}

let threatFeedsConsole: ThreatFeedsConsole | null = null

export async function loadThreatFeeds(): Promise<ThreatFeedsConsole> {
  if (threatFeedsConsole === null) {
    const create = await loadWebThreatFeedsFactory()
    threatFeedsConsole = create(webThreatFeedsHost)
  }
  return threatFeedsConsole
}

async function licensedThreatFeeds(): Promise<ThreatFeedsConsole> {
  try {
    return await loadThreatFeeds()
  } catch (error) {
    logger.error("threat feed module unavailable for a licensed tenant", { errorName: errorNameOf(error) })
    throw new ApiError(503, THREAT_FEED_UNAVAILABLE_MESSAGE)
  }
}

export async function threatFeedPackRef(
  tenantId: string,
  licensed: boolean,
): Promise<WebSearchPolicy.ThreatFeedPackRef | null> {
  if (!licensed) return null
  return (await licensedThreatFeeds()).packRef(tenantId)
}

export async function tenantThreatFeedPackBytes(tenantId: string, sha256: string): Promise<Uint8Array | null> {
  if (!(await threatFeedsLicensed(tenantId))) return null
  return (await licensedThreatFeeds()).tenantPackBytes(tenantId, sha256)
}

async function deploymentTenantId(): Promise<string> {
  try {
    return await resolveConfiguredIntegrationTenantId()
  } catch (error) {
    throw unavailable("threat feed deployment tenant lookup failed", error)
  }
}

export async function deploymentThreatFeedPackBytes(sha256: string): Promise<Uint8Array | null> {
  if (!(await threatFeedsLicensed(await deploymentTenantId()))) return null
  return (await licensedThreatFeeds()).combinedPackBytes(sha256)
}

export async function activeThreatFeedPack(tenantId: string): Promise<CategoryPack | null> {
  if (!(await threatFeedsLicensed(tenantId))) return null
  return (await licensedThreatFeeds()).activePack(tenantId)
}
