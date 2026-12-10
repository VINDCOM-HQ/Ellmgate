import { createHash } from "node:crypto"
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm"
import { EngineContract } from "@vindcom/platform-core/config/engine-contract"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { AgentAuditBatch } from "@vindcom/enterprise-core/audit/agent-audit-batch"
import { withTenantDbTransaction } from "#db"
import { clientCompatibilitySignalTable, type ClientCompatibilitySignalSource } from "#schema"
import { parseBoundedJson } from "#lib/server/bounded-json.ts"
import { logger } from "#lib/server/server-logger.ts"
import { SUPPORTED_ENGINE_CONTRACT, semverOrNull } from "#lib/server/agent-update-status.ts"

export const CLIENT_HEADER = "x-ellmgate-client"
export const SIGNAL_WINDOW_DAYS = 7
export const SIGNALS_LISTED = 200
export const MAX_SIGNALS_PER_USER = 20

const DAY_MS = 86_400_000
const DEVICE_KEY = /^[!-~]{1,128}$/
const AGENT_TYPE = /^[a-z]{1,64}$/

export type SignalReason = "audit_content_unknown" | "audit_event_id_unknown" | "config_contract_newer"

export interface ClientIdentity {
  readonly agentType: string | null
  readonly version: string | null
}

export interface SignalContext {
  readonly tenantId: string
  readonly userId: string | null
  readonly client: ClientIdentity
}

export interface CompatibilitySignal {
  readonly source: ClientCompatibilitySignalSource
  readonly userId: string | null
  readonly agentType: string | null
  readonly clientVersion: string | null
  readonly reason: string
  readonly seenCount: number
  readonly firstSeenAt: string
  readonly lastSeenAt: string
}

export function clientFromHeader(value: string | null | undefined): ClientIdentity {
  const product = (value ?? "").split(";")[0]?.trim() ?? ""
  const slash = product.indexOf("/")
  if (slash <= 0) return { agentType: null, version: null }
  const agentType = product.slice(0, slash)
  return {
    agentType: AGENT_TYPE.test(agentType) ? agentType : null,
    version: semverOrNull(product.slice(slash + 1)),
  }
}

export function signalContext(request: Request, tenantId: string, userId: string | null): SignalContext {
  return { tenantId, userId, client: clientFromHeader(request.headers.get(CLIENT_HEADER)) }
}

type Issue = { readonly code: string; readonly errors?: readonly (readonly Issue[])[] }

function isUnknownContent(issue: Issue): boolean {
  if (issue.code === "unrecognized_keys" || issue.code === "invalid_value") return true
  if (issue.code !== "invalid_union") return false
  const branches = issue.errors ?? []
  if (branches.length === 0) return true
  return branches.some((branch) => branch.length > 0 && branch.every(isUnknownContent))
}

export function auditBatchHasUnknownContent(raw: unknown): boolean {
  const parsed = AgentAuditBatch.Batch.safeParse(raw)
  if (parsed.success) return false
  const issues: readonly Issue[] = parsed.error.issues
  return issues.length > 0 && issues.every(isUnknownContent)
}

function field(raw: unknown, key: string): unknown {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? Reflect.get(raw, key) : undefined
}

function stringMatching(value: unknown, pattern: RegExp): string | null {
  return typeof value === "string" && pattern.test(value) ? value : null
}

function rawJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch {
    return undefined
  }
}

type SignalTransaction = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export type DeviceAdmission = (deviceId: string) => Promise<boolean>

async function admitted(admits: DeviceAdmission, deviceId: string): Promise<boolean> {
  try {
    return await admits(deviceId)
  } catch (error) {
    logger.warn("client compatibility signal skipped: the device binding could not be checked", {
      error: errorName(error),
    })
    return false
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

function sameUser(userId: string | null) {
  return userId === null ? isNull(clientCompatibilitySignalTable.userId) : eq(clientCompatibilitySignalTable.userId, userId)
}

async function pruneSignals(tx: SignalTransaction, tenantId: string, userId: string | null): Promise<void> {
  const t = clientCompatibilitySignalTable
  await tx
    .delete(t)
    .where(and(eq(t.tenantId, tenantId), lt(t.lastSeenAt, sql`now() - make_interval(days => ${SIGNAL_WINDOW_DAYS})`)))
  const kept = tx
    .select({ source: t.source, deviceKey: t.deviceKey })
    .from(t)
    .where(and(eq(t.tenantId, tenantId), sameUser(userId)))
    .orderBy(desc(t.lastSeenAt), desc(t.deviceKey))
    .limit(MAX_SIGNALS_PER_USER)
  await tx
    .delete(t)
    .where(and(eq(t.tenantId, tenantId), sameUser(userId), sql`(${t.source}, ${t.deviceKey}) NOT IN (${kept})`))
}

interface SignalInput {
  readonly source: ClientCompatibilitySignalSource
  readonly deviceKey: string
  readonly agentType: string | null
  readonly reason: SignalReason
}

export async function recordCompatibilitySignal(context: SignalContext, input: SignalInput): Promise<void> {
  if (!DEVICE_KEY.test(input.deviceKey)) return
  const row = {
    tenantId: context.tenantId,
    source: input.source,
    deviceKey: input.deviceKey,
    userId: context.userId,
    agentType: input.agentType ?? context.client.agentType,
    clientVersion: context.client.version,
    reason: input.reason,
  }
  try {
    await withTenantDbTransaction(context.tenantId, async (tx) => {
      await tx
        .insert(clientCompatibilitySignalTable)
        .values(row)
        .onConflictDoUpdate({
          target: [
            clientCompatibilitySignalTable.tenantId,
            clientCompatibilitySignalTable.source,
            clientCompatibilitySignalTable.deviceKey,
          ],
          set: {
            userId: row.userId,
            agentType: row.agentType,
            clientVersion: row.clientVersion,
            reason: row.reason,
            seenCount: sql`LEAST(${clientCompatibilitySignalTable.seenCount} + 1, 2147483647)`,
            lastSeenAt: sql`now()`,
          },
        })
      await pruneSignals(tx, context.tenantId, context.userId)
    })
  } catch (error) {
    logger.warn("client compatibility signal not recorded", {
      tenantId: context.tenantId,
      source: input.source,
      error: errorName(error),
    })
  }
}

export async function clearCompatibilitySignal(
  tenantId: string,
  source: ClientCompatibilitySignalSource,
  deviceKey: string,
): Promise<void> {
  if (!DEVICE_KEY.test(deviceKey)) return
  try {
    await withTenantDbTransaction(tenantId, (tx) =>
      tx
        .delete(clientCompatibilitySignalTable)
        .where(
          and(
            eq(clientCompatibilitySignalTable.tenantId, tenantId),
            eq(clientCompatibilitySignalTable.source, source),
            eq(clientCompatibilitySignalTable.deviceKey, deviceKey),
          ),
        ),
    )
  } catch (error) {
    logger.warn("client compatibility signal not cleared", {
      tenantId,
      source,
      error: errorName(error),
    })
  }
}

export async function parseDeviceAuditBatch(
  bytes: Uint8Array,
  context: SignalContext,
  admits: DeviceAdmission,
): Promise<AgentAuditBatch.Batch> {
  const body = await parseNoting(bytes, context, admits)
  const mismatched = AgentAuditBatch.firstMismatchedEventId(body)
  if (mismatched >= 0 && (await admitted(admits, body.deviceId))) {
    await recordCompatibilitySignal(context, {
      source: "audit_batch",
      deviceKey: auditDeviceKey(context.userId, body.deviceId),
      agentType: body.agentType,
      reason: "audit_event_id_unknown",
    })
  }
  if (mismatched >= 0) {
    throw validationError(`events.${mismatched}.event.eventId`, "The event id does not match its category and action")
  }
  return body
}

async function parseNoting(
  bytes: Uint8Array,
  context: SignalContext,
  admits: DeviceAdmission,
): Promise<AgentAuditBatch.Batch> {
  try {
    return parseBoundedJson(bytes, AgentAuditBatch.Batch)
  } catch (error) {
    const raw = rawJson(bytes)
    const deviceId = stringMatching(field(raw, "deviceId"), DEVICE_KEY)
    if (deviceId !== null && auditBatchHasUnknownContent(raw) && (await admitted(admits, deviceId))) {
      await recordCompatibilitySignal(context, {
        source: "audit_batch",
        deviceKey: auditDeviceKey(context.userId, deviceId),
        agentType: stringMatching(field(raw, "agentType"), AGENT_TYPE),
        reason: "audit_content_unknown",
      })
    }
    throw error
  }
}

function hashedKey(prefix: string, parts: readonly (string | null | undefined)[]): string {
  const digest = createHash("sha256")
    .update(parts.map((part) => part ?? "-").join("\n"))
    .digest("hex")
  return `${prefix}-${digest.slice(0, 40)}`
}

export function configDeviceKey(userId: string | null, agentType: string | null, hostname: string | undefined): string {
  return hashedKey("cfg", [userId, agentType, hostname])
}

export function auditDeviceKey(userId: string | null, deviceId: string): string {
  return hashedKey("aud", [userId, deviceId])
}

export async function clearAuditBatchSignal(context: SignalContext, deviceId: string): Promise<void> {
  await clearCompatibilitySignal(context.tenantId, "audit_batch", auditDeviceKey(context.userId, deviceId))
}

export async function noteConfigContract(
  request: Request,
  context: SignalContext,
  hostname: string | undefined,
): Promise<void> {
  const reported = EngineContract.fromHeader(request.headers.get(EngineContract.HEADER))
  const deviceKey = configDeviceKey(context.userId, context.client.agentType, hostname)
  if (reported !== undefined && reported > SUPPORTED_ENGINE_CONTRACT) {
    await recordCompatibilitySignal(context, {
      source: "config_request",
      deviceKey,
      agentType: null,
      reason: "config_contract_newer",
    })
    return
  }
  await clearCompatibilitySignal(context.tenantId, "config_request", deviceKey)
}

function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export async function recentCompatibilitySignals(tenantId: string, now: Date): Promise<CompatibilitySignal[]> {
  const since = new Date(now.getTime() - SIGNAL_WINDOW_DAYS * DAY_MS)
  const rows = await withTenantDbTransaction(tenantId, (tx) =>
    tx
      .select({
        source: clientCompatibilitySignalTable.source,
        userId: clientCompatibilitySignalTable.userId,
        agentType: clientCompatibilitySignalTable.agentType,
        clientVersion: clientCompatibilitySignalTable.clientVersion,
        reason: clientCompatibilitySignalTable.reason,
        seenCount: clientCompatibilitySignalTable.seenCount,
        firstSeenAt: clientCompatibilitySignalTable.firstSeenAt,
        lastSeenAt: clientCompatibilitySignalTable.lastSeenAt,
      })
      .from(clientCompatibilitySignalTable)
      .where(and(eq(clientCompatibilitySignalTable.tenantId, tenantId), gt(clientCompatibilitySignalTable.lastSeenAt, since)))
      .orderBy(desc(clientCompatibilitySignalTable.lastSeenAt))
      .limit(SIGNALS_LISTED),
  )
  return rows.flatMap((row) => {
    const firstSeenAt = iso(row.firstSeenAt)
    const lastSeenAt = iso(row.lastSeenAt)
    if (firstSeenAt === null || lastSeenAt === null) return []
    return [
      {
        source: row.source,
        userId: row.userId ?? null,
        agentType: row.agentType ?? null,
        clientVersion: row.clientVersion ?? null,
        reason: row.reason,
        seenCount: row.seenCount,
        firstSeenAt,
        lastSeenAt,
      },
    ]
  })
}

export interface SignalMatchable {
  readonly userId: string
  readonly agentType: string
  readonly engineVersion: string | null
}

export function signalMatchesRegistration(signal: CompatibilitySignal, registration: SignalMatchable): boolean {
  return (
    signal.userId !== null &&
    signal.userId === registration.userId &&
    signal.agentType === registration.agentType &&
    signal.clientVersion !== null &&
    signal.clientVersion === registration.engineVersion
  )
}

export function hasMatchingSignal(signals: readonly CompatibilitySignal[], registration: SignalMatchable): boolean {
  return signals.some((signal) => signalMatchesRegistration(signal, registration))
}
