import { and, asc, count, eq, lt, sql } from "drizzle-orm"
import type { Database } from "#db"
import { deviceAuditChainTable, type DeviceAuditDelivery } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import type { DeviceAuditScope } from "./agent-audit-binding"

export type ChainWriter = Pick<Database, "insert" | "select" | "update" | "delete">

export const MAX_DEVICE_CHAINS_PER_CALLER = 64
export const IDLE_DEVICE_CHAIN_DAYS = 90
export const DEVICE_CHAIN_LIMIT_CODE = "audit_device_limit"

export type DeviceChainKey = {
  readonly tenantId: string
  readonly deviceId: string
  readonly scope: DeviceAuditScope
}

export type DeviceChainSeed = {
  readonly actorId: string | null
  readonly agentType: string
  readonly delivery: DeviceAuditDelivery
}

export type DeviceChainState = {
  readonly lastSequence: number | null
  readonly lastHash: string | null
  readonly publicKey: string | null
  readonly reportedRecords: number
  readonly integrityAlerts: number
  readonly findings: number
}

export type DeviceChainUpdate = {
  readonly actorId: string | null
  readonly agentType: string
  readonly delivery: DeviceAuditDelivery
  readonly lastSequence: number | null
  readonly lastHash: string | null
  readonly publicKey: string | null
  readonly reportedRecords: number
  readonly integrityAlerts: number
  readonly findings: number
  readonly lastRecordAt?: Date
  readonly lastReportAt?: Date
  readonly lastFinding?: string
  readonly lastFindingAt?: Date
}

export type DeviceChainFinding = "chain_break" | "key_changed" | "report_gap" | "report_unverified"

export function deviceChainLimitError(): ApiError {
  return new ApiError(
    409,
    "This account already reports audit records from the most devices the console keeps",
    DEVICE_CHAIN_LIMIT_CODE,
  )
}

function sameDevice(key: DeviceChainKey) {
  const t = deviceAuditChainTable
  return and(
    eq(t.tenantId, key.tenantId),
    eq(t.deviceId, key.deviceId),
    eq(t.caller, key.scope.caller),
    eq(t.enrollment, key.scope.enrollment),
  )
}

async function selectLocked(writer: ChainWriter, key: DeviceChainKey): Promise<DeviceChainState | undefined> {
  const t = deviceAuditChainTable
  const [row] = await writer
    .select({
      lastSequence: t.lastSequence,
      lastHash: t.lastHash,
      publicKey: t.publicKey,
      reportedRecords: t.reportedRecords,
      integrityAlerts: t.integrityAlerts,
      findings: t.findings,
    })
    .from(t)
    .where(sameDevice(key))
    .for("update")
  return row
}

async function admitNewDevice(writer: ChainWriter, key: DeviceChainKey): Promise<void> {
  const t = deviceAuditChainTable
  const sameCaller = and(eq(t.tenantId, key.tenantId), eq(t.caller, key.scope.caller))
  await writer
    .delete(t)
    .where(and(sameCaller, lt(t.updatedAt, sql`now() - make_interval(days => ${IDLE_DEVICE_CHAIN_DAYS})`)))
  const [held] = await writer.select({ rows: count() }).from(t).where(sameCaller)
  if ((held?.rows ?? 0) >= MAX_DEVICE_CHAINS_PER_CALLER) throw deviceChainLimitError()
}

export async function lockDeviceChain(
  writer: ChainWriter,
  key: DeviceChainKey,
  seed: DeviceChainSeed,
): Promise<DeviceChainState> {
  const existing = await selectLocked(writer, key)
  if (existing) return existing
  await admitNewDevice(writer, key)
  const t = deviceAuditChainTable
  await writer
    .insert(t)
    .values({
      tenantId: key.tenantId,
      deviceId: key.deviceId,
      caller: key.scope.caller,
      enrollment: key.scope.enrollment,
      actorId: seed.actorId,
      agentType: seed.agentType,
      delivery: seed.delivery,
    })
    .onConflictDoNothing()
  const row = await selectLocked(writer, key)
  if (!row) throw new Error("the device audit chain row could not be locked")
  return row
}

export async function saveDeviceChain(
  writer: ChainWriter,
  key: DeviceChainKey,
  update: DeviceChainUpdate,
  now: Date = new Date(),
): Promise<void> {
  await writer
    .update(deviceAuditChainTable)
    .set({ ...update, updatedAt: now })
    .where(sameDevice(key))
}

export async function chainBoundCaller(
  writer: ChainWriter,
  tenantId: string,
  deviceId: string,
): Promise<string | null> {
  const t = deviceAuditChainTable
  const [first] = await writer
    .select({ caller: t.caller })
    .from(t)
    .where(and(eq(t.tenantId, tenantId), eq(t.deviceId, deviceId)))
    .orderBy(asc(t.createdAt), asc(t.caller))
    .limit(1)
  return first?.caller ?? null
}
