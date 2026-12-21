import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import { resolveTenantActivationAccess, syncStoredLicenceStatus } from "#lib/server/license-sync.ts"
import { EntitlementTokenResponseSchema, type SignedEntitlementToken } from "#lib/server/entitlement-token.ts"
import { readCappedResponseText } from "#lib/server/capped-response-text.ts"
import { activationRequestHeaders } from "#lib/server/activation-http.ts"
import { logger } from "#lib/server/server-logger.ts"

type CachedToken = {
  readonly revision: string
  readonly token: SignedEntitlementToken
  readonly expiresAtMs: number
}

type Denial = {
  readonly revision: string
  readonly untilMs: number
}

type FetchResult =
  | { readonly kind: "token"; readonly token: SignedEntitlementToken; readonly expiresAtMs: number }
  | { readonly kind: "denied"; readonly status: number }
  | { readonly kind: "unavailable" }

const REFRESH_SKEW_MS = 120_000
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024
export const ENTITLEMENT_DENIAL_CACHE_MS = 60_000
const DENIAL_STATUSES: ReadonlySet<number> = new Set([401, 403])
const NO_USABLE_LICENCE_STATUS = 403

const cache = new Map<string, CachedToken>()
const denials = new Map<string, Denial>()
const refreshing = new Map<string, Promise<SignedEntitlementToken | null>>()
const statusSynced = new Map<string, string>()

function refreshSlot(tenantId: string, revision: string): string {
  return `${tenantId}\u0000${revision}`
}

function cachedFor(tenantId: string, revision: string): CachedToken | undefined {
  const entry = cache.get(tenantId)
  if (entry === undefined || entry.revision === revision) return entry
  cache.delete(tenantId)
  return undefined
}

function fresh(entry: CachedToken | undefined, now: number): entry is CachedToken {
  return entry !== undefined && entry.expiresAtMs - REFRESH_SKEW_MS > now
}

function unexpired(tenantId: string, revision: string, now: number): SignedEntitlementToken | null {
  const entry = cachedFor(tenantId, revision)
  return entry !== undefined && entry.expiresAtMs > now ? entry.token : null
}

function deniedUntil(tenantId: string, revision: string, now: number): boolean {
  const denial = denials.get(tenantId)
  if (denial === undefined) return false
  if (denial.revision === revision && denial.untilMs > now) return true
  denials.delete(tenantId)
  return false
}

function parseBody(text: string | null): unknown {
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function fetchEntitlementToken(activationServerUrl: string, tenantApiKey: string): Promise<FetchResult> {
  requireHttpTransport(activationServerUrl)
  const response = await fetch(`${activationServerUrl}/api/v1/entitlement/token`, {
    redirect: "error",
    method: "POST",
    headers: activationRequestHeaders({
      Accept: "application/json",
      Authorization: `Bearer ${tenantApiKey}`,
    }),
    signal: AbortSignal.timeout(15_000),
  })

  if (DENIAL_STATUSES.has(response.status)) {
    await response.body?.cancel()
    return { kind: "denied", status: response.status }
  }
  if (!response.ok) {
    await response.body?.cancel()
    return { kind: "unavailable" }
  }

  const body = parseBody(await readCappedResponseText(response, MAX_TOKEN_RESPONSE_BYTES))
  const envelope = EntitlementTokenResponseSchema.safeParse(
    typeof body === "object" && body !== null && "data" in body ? body.data : undefined,
  )
  if (!envelope.success) {
    return { kind: "unavailable" }
  }

  return { kind: "token", token: envelope.data.token, expiresAtMs: Date.parse(envelope.data.expiresAt) }
}

function ownsSlot(entry: { readonly revision: string } | undefined, revision: string): boolean {
  return entry === undefined || entry.revision === revision
}

function syncStatusOnce(tenantId: string, revision: string): void {
  if (statusSynced.get(tenantId) === revision) return
  statusSynced.set(tenantId, revision)
  void syncStoredLicenceStatus(tenantId, revision)
}

function recordDenial(tenantId: string, revision: string, status: number, now: number): null {
  if (ownsSlot(cache.get(tenantId), revision)) cache.delete(tenantId)
  if (ownsSlot(denials.get(tenantId), revision)) {
    denials.set(tenantId, { revision, untilMs: now + ENTITLEMENT_DENIAL_CACHE_MS })
  }
  logger.warn("entitlement token refused by the activation server", { tenantId, status })
  if (status === NO_USABLE_LICENCE_STATUS) syncStatusOnce(tenantId, revision)
  return null
}

function storeToken(
  tenantId: string,
  revision: string,
  result: Extract<FetchResult, { kind: "token" }>,
  now: number,
): SignedEntitlementToken | null {
  if (result.expiresAtMs <= now) {
    logger.warn("entitlement token from the activation server has already expired", { tenantId })
    return unexpired(tenantId, revision, now)
  }
  if (ownsSlot(cache.get(tenantId), revision)) {
    cache.set(tenantId, { revision, token: result.token, expiresAtMs: result.expiresAtMs })
  }
  return result.token
}

async function refresh(tenantId: string, revision: string): Promise<SignedEntitlementToken | null> {
  const access = await resolveTenantActivationAccess(tenantId)
  if (!access) {
    return unexpired(tenantId, revision, Date.now())
  }

  try {
    const result = await fetchEntitlementToken(access.activationServerUrl, access.tenantApiKey)
    const now = Date.now()
    if (result.kind === "denied") return recordDenial(tenantId, revision, result.status, now)
    if (result.kind === "unavailable") return unexpired(tenantId, revision, now)
    return storeToken(tenantId, revision, result, now)
  } catch (error) {
    logger.warn("entitlement token fetch failed", {
      tenantId,
      error: error,
    })
    return unexpired(tenantId, revision, Date.now())
  }
}

export function forgetEntitlementToken(tenantId: string): void {
  cache.delete(tenantId)
  denials.delete(tenantId)
  statusSynced.delete(tenantId)
}

export async function getEntitlementTokenForGateway(
  tenantId: string,
  revision: string,
): Promise<SignedEntitlementToken | null> {
  const now = Date.now()
  const cached = cachedFor(tenantId, revision)
  if (fresh(cached, now)) {
    return cached.token
  }
  if (deniedUntil(tenantId, revision, now)) {
    return null
  }

  const slot = refreshSlot(tenantId, revision)
  const inFlight = refreshing.get(slot)
  if (inFlight !== undefined) return inFlight

  const pending = refresh(tenantId, revision).finally(() => {
    refreshing.delete(slot)
  })
  refreshing.set(slot, pending)
  return pending
}
