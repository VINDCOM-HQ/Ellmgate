import { eq, and, sql } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { License } from "@vindcom/platform-core/schemas/license"
import { openTenantCredential } from "#lib/server/tenant-credential-seal.ts"
import { resolveActivationServerUrl } from "#lib/server/activation-client.ts"
import {
  postActivationHeartbeat,
  type HeartbeatDelivery,
  type HeartbeatRefusal,
} from "#lib/server/activation-heartbeat-client.ts"
import type { ActivationErrorCode } from "#lib/server/activation-http.ts"
import { refreshTenantActivationApiKey } from "#lib/server/activation-provision.ts"
import { resolveAdminConsoleVersion } from "#lib/server/activation-console-version.ts"
import {
  applyActivationServerHeartbeatState,
  markStoredLicenseSuspended,
} from "#lib/server/license-activation-state.ts"
import { countActiveSeats } from "#lib/server/license-seats.ts"
import { logger } from "#lib/server/server-logger.ts"
import { exponentialBackoffMs } from "@vindcom/platform-core/api/retry-policy"

interface SchedulerState {
  intervalId: ReturnType<typeof setInterval> | null
  isRunning: boolean
}

const state: SchedulerState = {
  intervalId: null,
  isRunning: false,
}

const DEFAULT_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000
const RATE_LIMIT_FALLBACK_BASE_MS = 1000
const RATE_LIMIT_FALLBACK_CAP_MS = 60_000
const AUTHORITATIVE_STATUSES: ReadonlySet<number> = new Set([401, 403, 404, 409])

export type HeartbeatTenant = {
  id: string
  name: string
  tenantApiKey: string
  licenseKey: string
  currentSeatCount: number
}

export type HeartbeatOutcome = "applied" | "suspended" | "rejected" | "malformed" | "deferred" | "reregister_failed"

export type HeartbeatDeps = {
  post: typeof postActivationHeartbeat
  refreshApiKey: (tenant: HeartbeatTenant, activationServerUrl: string) => Promise<string>
  applyState: typeof applyActivationServerHeartbeatState
  markSuspended: (tenantId: string) => Promise<void>
  sleep: (ms: number) => Promise<void>
  now: () => Date
  random: () => number
}

type Step =
  | { action: "apply"; data: License.HeartbeatResponse }
  | { action: "suspend" }
  | { action: "reregister" }
  | { action: "rate_limited"; delayMs: number | null }
  | { action: "defer"; status: number | null }
  | { action: "stop"; outcome: HeartbeatOutcome; status: number | null; code: ActivationErrorCode | null }

const defaultDeps: HeartbeatDeps = {
  post: postActivationHeartbeat,
  refreshApiKey: async (tenant, activationServerUrl) => {
    const refreshed = await refreshTenantActivationApiKey({
      tenantId: tenant.id,
      tenantName: tenant.name,
      activationServerUrl,
    })
    return refreshed.apiKey
  },
  applyState: applyActivationServerHeartbeatState,
  markSuspended: markStoredLicenseSuspended,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => new Date(),
  random: Math.random,
}

export function startLicenseHeartbeat(intervalMs: number = DEFAULT_INTERVAL_MS): void {
  if (state.isRunning) return

  state.isRunning = true

  sendAllTenantHeartbeats().catch((err) => {
    logger.error("license heartbeat initial run failed", { error: err })
  })

  state.intervalId = setInterval(() => {
    sendAllTenantHeartbeats().catch((err) => {
      logger.error("license heartbeat scheduled run failed", { error: err })
    })
  }, intervalMs)
}

export function stopLicenseHeartbeat(): void {
  if (state.intervalId) {
    clearInterval(state.intervalId)
    state.intervalId = null
  }
  state.isRunning = false
}

export function buildHeartbeatPayload(tenant: HeartbeatTenant, now: Date): License.HeartbeatRequest {
  return {
    tenantId: tenant.id,
    licenseKey: tenant.licenseKey,
    currentSeatCount: tenant.currentSeatCount,
    adminConsoleVersion: resolveAdminConsoleVersion(),
    sentAt: now.toISOString(),
  }
}

function isReRegisterTrigger(status: number, refusal: HeartbeatRefusal): boolean {
  return status === 401 || (status === 403 && refusal === "hmac_signature")
}

function rejectedStep(delivery: Extract<HeartbeatDelivery, { kind: "rejected" }>, reRegistered: boolean): Step {
  const { status, code, refusal, data } = delivery
  if (isReRegisterTrigger(status, refusal) && !reRegistered) return { action: "reregister" }
  if (AUTHORITATIVE_STATUSES.has(status)) {
    if (data) return { action: "apply", data }
    if (status === 403 && refusal === "no_active_license") return { action: "suspend" }
    if (code === "activation_blocked") return { action: "defer", status }
    return { action: "stop", outcome: "rejected", status, code }
  }
  if (status === 429) return { action: "rate_limited", delayMs: delivery.retryAfterMs }
  if (status >= 500) return { action: "defer", status }
  return { action: "stop", outcome: "rejected", status, code }
}

function nextStep(delivery: HeartbeatDelivery, reRegistered: boolean): Step {
  switch (delivery.kind) {
    case "accepted":
      return { action: "apply", data: delivery.data }
    case "network":
      return { action: "defer", status: null }
    case "malformed":
      return { action: "stop", outcome: "malformed", status: delivery.status, code: null }
    case "rejected":
      return rejectedStep(delivery, reRegistered)
  }
}

async function applyHeartbeatData(tenantId: string, data: License.HeartbeatResponse, deps: HeartbeatDeps) {
  await deps.applyState(tenantId, {
    status: data.status,
    features: data.features,
    gracePeriodUntil: data.gracePeriodUntil,
  })
}

function logStop(tenantId: string, step: Extract<Step, { action: "stop" }>): HeartbeatOutcome {
  const fields = { tenantId, status: step.status, code: step.code }
  if (step.outcome === "malformed") {
    logger.error("license heartbeat response did not match the activation contract; state unchanged", fields)
  } else {
    logger.warn("license heartbeat rejected by the activation server", fields)
  }
  return step.outcome
}

async function reRegister(
  tenant: HeartbeatTenant,
  activationServerUrl: string,
  deps: HeartbeatDeps,
): Promise<string | null> {
  try {
    return await deps.refreshApiKey(tenant, activationServerUrl)
  } catch (error) {
    logger.warn("license heartbeat re-registration failed", { tenantId: tenant.id, error })
    return null
  }
}

function deferToNextHeartbeat(tenantId: string, status: number | null): HeartbeatOutcome {
  logger.warn("license heartbeat not delivered; the next scheduled heartbeat will try again", { tenantId, status })
  return "deferred"
}

type DeliveryState = {
  readonly tenantApiKey: string
  readonly reRegistered: boolean
  readonly rateLimitRetried: boolean
}

async function deliverOnce(
  tenant: HeartbeatTenant,
  activationServerUrl: string,
  deps: HeartbeatDeps,
  delivery: DeliveryState,
): Promise<HeartbeatOutcome> {
  const payload = buildHeartbeatPayload(tenant, deps.now())
  const sent = await deps.post({ activationServerUrl, tenantApiKey: delivery.tenantApiKey, payload })
  const step = nextStep(sent, delivery.reRegistered)
  switch (step.action) {
    case "apply":
      await applyHeartbeatData(tenant.id, step.data, deps)
      return "applied"
    case "suspend":
      await deps.markSuspended(tenant.id)
      return "suspended"
    case "stop":
      return logStop(tenant.id, step)
    case "defer":
      return deferToNextHeartbeat(tenant.id, step.status)
    case "reregister": {
      const refreshed = await reRegister(tenant, activationServerUrl, deps)
      if (!refreshed) return "reregister_failed"
      return deliverOnce(tenant, activationServerUrl, deps, { ...delivery, tenantApiKey: refreshed, reRegistered: true })
    }
    case "rate_limited": {
      if (delivery.rateLimitRetried) return deferToNextHeartbeat(tenant.id, 429)
      const fallback = exponentialBackoffMs(1, RATE_LIMIT_FALLBACK_BASE_MS, RATE_LIMIT_FALLBACK_CAP_MS, deps.random)
      await deps.sleep(step.delayMs ?? fallback)
      return deliverOnce(tenant, activationServerUrl, deps, { ...delivery, rateLimitRetried: true })
    }
  }
}

export async function deliverTenantHeartbeat(
  tenant: HeartbeatTenant,
  activationServerUrl: string,
  deps: HeartbeatDeps = defaultDeps,
): Promise<HeartbeatOutcome> {
  return deliverOnce(tenant, activationServerUrl, deps, {
    tenantApiKey: tenant.tenantApiKey,
    reRegistered: false,
    rateLimitRetried: false,
  })
}

interface TenantRow {
  id: string
  name: string
  tenantApiKeyEnc: string | null
  licenseKeyEnc: string | null
}

async function sendTenantHeartbeat(tenant: TenantRow, activationServerUrl: string): Promise<void> {
  if (!tenant.tenantApiKeyEnc || !tenant.licenseKeyEnc) return
  const tenantApiKey = await openTenantCredential(tenant.tenantApiKeyEnc, {
    tenantId: tenant.id,
    field: "tenant_api_key",
  })
  const licenseKey = await openTenantCredential(tenant.licenseKeyEnc, { tenantId: tenant.id, field: "license_key" })
  const currentSeatCount = await countActiveSeats(tenant.id)
  await deliverTenantHeartbeat(
    { id: tenant.id, name: tenant.name, tenantApiKey, licenseKey, currentSeatCount },
    activationServerUrl,
  )
}

async function sendAllTenantHeartbeats(): Promise<void> {
  const activationServerUrl = resolveActivationServerUrl()
  if (!activationServerUrl) return

  const tenants = await db()
    .select({
      id: tenantTable.id,
      name: tenantTable.name,
      tenantApiKeyEnc: tenantTable.tenantApiKeyEnc,
      licenseKeyEnc: tenantTable.licenseKeyEnc,
    })
    .from(tenantTable)
    .where(and(eq(tenantTable.enabled, true), sql`${tenantTable.tenantApiKeyEnc} IS NOT NULL`))

  for (const tenant of tenants) {
    try {
      await sendTenantHeartbeat(tenant, activationServerUrl)
    } catch (err) {
      logger.error("license heartbeat failed for tenant", { tenantId: tenant.id, error: err })
    }
  }
}
