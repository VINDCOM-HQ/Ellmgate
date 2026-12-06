import { randomUUID } from "node:crypto"
import { now } from "@vindcom/admin-console-core/clock"
import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, eq, lt, sql } from "drizzle-orm"
import { z } from "zod"
import { runInTenantRlsScope, withSystemRlsBypass } from "#db"
import { tenantDataKeyRotationTable, tenantDataKeyTable, tenantDataKeyVersionTable } from "#schema"
import { auditLogDataKeyRotation } from "#lib/server/audit.ts"
import { LEGACY_KEY_VERSION } from "#lib/server/envelope.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  clearTenantDekCache,
  RETIRED_WRAPPED_KEY,
  tenantDataKeyForVersion,
  type TenantDataKey,
} from "#lib/server/tenant-dek.ts"
import type { SealedFieldFamilyDescriptor } from "./descriptor"
import { loadSealedFieldFamilies, type FamilyLoad } from "./families"
import { claimRotationLease, renewRotationLease } from "./lease"
import {
  parseProgress,
  type FamilyProgress,
  type RotationBlockedReason,
  type RotationProgress,
  type RotationRow,
  type UnregisteredColumn,
} from "./progress"
import { countPending, resealBatch, type TenantTx } from "./reseal"
import { unregisteredSealedColumns } from "./unregistered-scan"

export const DATA_KEY_ROTATION_BATCH_SIZE = 200
export const DATA_KEY_ROTATION_LEASE_MS = 60_000
export const DATA_KEY_ROTATION_QUIET_MS = 60_000
export const DATA_KEY_ROTATION_RETRY_MS = 15_000

export type RotationRunOptions = {
  readonly workerId?: string
  readonly batchSize?: number
  readonly leaseMs?: number
  readonly quietMs?: number
  readonly retryMs?: number
  readonly stopAfterBatches?: number
  readonly loadFamilies?: () => Promise<FamilyLoad>
}

export type RotationRunOutcome = "busy" | "interrupted" | "blocked" | "pending" | "waiting" | "completed"

type Settings = Required<Omit<RotationRunOptions, "stopAfterBatches">> & { readonly stopAfterBatches: number | null }

type PassResult = {
  readonly families: Readonly<Record<string, FamilyProgress>>
  readonly resealed: number
  readonly interrupted: boolean
}

type Census = {
  readonly families: Readonly<Record<string, FamilyProgress>>
  readonly unregistered: readonly UnregisteredColumn[]
}

class RotationInterrupted extends Error {
  constructor() {
    super("Data key rotation pass stopped before it finished")
    this.name = "RotationInterrupted"
  }
}

function settingsFor(options: RotationRunOptions): Settings {
  return {
    workerId: options.workerId ?? `console-${randomUUID()}`,
    batchSize: options.batchSize ?? DATA_KEY_ROTATION_BATCH_SIZE,
    leaseMs: options.leaseMs ?? DATA_KEY_ROTATION_LEASE_MS,
    quietMs: options.quietMs ?? DATA_KEY_ROTATION_QUIET_MS,
    retryMs: options.retryMs ?? DATA_KEY_ROTATION_RETRY_MS,
    stopAfterBatches: options.stopAfterBatches ?? null,
    loadFamilies: options.loadFamilies ?? loadSealedFieldFamilies,
  }
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

function reportUnreadable(tenantId: string, rotationId: string) {
  return (family: string, error: unknown): void => {
    logger.error("sealed value could not be opened during data key rotation", {
      security: true,
      event: "tenant_key_rotation_unreadable_value",
      tenantId,
      rotationId,
      family,
      errorName: errorNameOf(error),
    })
  }
}

type FamilyOutcome = { readonly resealed: number; readonly unreadable: number; readonly batches: number }

async function resealFamily(
  row: RotationRow,
  descriptor: SealedFieldFamilyDescriptor,
  target: TenantDataKey,
  settings: Settings,
  batchesUsed: number,
): Promise<FamilyOutcome> {
  const step = async (cursor: string | null, totals: FamilyOutcome): Promise<FamilyOutcome> => {
    if (settings.stopAfterBatches !== null && totals.batches >= settings.stopAfterBatches)
      throw new RotationInterrupted()
    const batch = await runInTenantRlsScope(row.tenantId, async (tx) => {
      if (!(await holdsRotation(tx, row, settings))) throw new RotationInterrupted()
      return resealBatch({
        tx,
        descriptor,
        tenantId: row.tenantId,
        target,
        keyFor: (version) => tenantDataKeyForVersion(row.tenantId, version),
        cursor,
        batchSize: settings.batchSize,
        reportUnreadable: reportUnreadable(row.tenantId, row.id),
      })
    })
    if (!(await renewRotationLease(row.id, settings.workerId, settings.leaseMs))) throw new RotationInterrupted()
    const next: FamilyOutcome = {
      resealed: totals.resealed + batch.resealed,
      unreadable: totals.unreadable + batch.unreadable,
      batches: totals.batches + 1,
    }
    return batch.rows < settings.batchSize ? next : step(batch.lastId, next)
  }
  return step(null, { resealed: 0, unreadable: 0, batches: batchesUsed })
}

type PassState = PassResult & { readonly batches: number }

async function resealPass(
  row: RotationRow,
  descriptors: readonly SealedFieldFamilyDescriptor[],
  target: TenantDataKey,
  settings: Settings,
): Promise<PassResult> {
  const previous = parseProgress(row.progress).families
  const initial: PassState = { families: {}, resealed: 0, interrupted: false, batches: 0 }
  return descriptors.reduce<Promise<PassState>>(async (running, descriptor) => {
    const totals = await running
    if (totals.interrupted) return totals
    try {
      const outcome = await resealFamily(row, descriptor, target, settings, totals.batches)
      const before = previous[descriptor.family]?.resealed ?? 0
      const progress: FamilyProgress = {
        resealed: before + outcome.resealed,
        remaining: 0,
        unreadable: outcome.unreadable,
      }
      return {
        families: { ...totals.families, [descriptor.family]: progress },
        resealed: totals.resealed + outcome.resealed,
        interrupted: false,
        batches: outcome.batches,
      }
    } catch (error) {
      if (error instanceof RotationInterrupted) return { ...totals, interrupted: true }
      throw error
    }
  }, Promise.resolve(initial))
}

async function census(
  tx: TenantTx,
  row: RotationRow,
  descriptors: readonly SealedFieldFamilyDescriptor[],
  pass: PassResult,
): Promise<Census> {
  const families = await descriptors.reduce<Promise<Record<string, FamilyProgress>>>(async (running, descriptor) => {
    const found = await running
    const remaining = await countPending(
      tx,
      descriptor.table,
      descriptor.tenantColumn,
      descriptor.column,
      row.tenantId,
      row.toVersion,
    )
    const seen = pass.families[descriptor.family] ?? { resealed: 0, remaining: 0, unreadable: 0 }
    return { ...found, [descriptor.family]: { ...seen, remaining } }
  }, Promise.resolve({}))
  const unregistered = await unregisteredSealedColumns(tx, row.tenantId, row.toVersion, descriptors)
  return { families, unregistered }
}

function totalsOf(families: Readonly<Record<string, FamilyProgress>>) {
  return Object.values(families).reduce(
    (sum, family) => ({
      remaining: sum.remaining + family.remaining,
      unreadable: sum.unreadable + family.unreadable,
      resealed: sum.resealed + family.resealed,
    }),
    { remaining: 0, unreadable: 0, resealed: 0 },
  )
}

function blockedReasonOf(found: Census): RotationBlockedReason | null {
  if (totalsOf(found.families).unreadable > 0) return "tenant_secret_unreadable"
  if (found.unregistered.length > 0) return "unregistered_sealed_column"
  return null
}

async function recordProgress(
  tx: TenantTx,
  row: RotationRow,
  found: Census,
  blockedReason: RotationBlockedReason | null,
  nextRunAt: Date,
  workerId: string,
): Promise<void> {
  const totals = totalsOf(found.families)
  const progress: RotationProgress = { families: { ...found.families }, unregistered: [...found.unregistered] }
  await tx
    .update(tenantDataKeyRotationTable)
    .set({
      progress,
      resealedCount: totals.resealed,
      remainingCount: totals.remaining,
      unreadableCount: totals.unreadable,
      blockedReason,
      updatedAt: sqlNow(),
      nextRunAt,
      leaseOwner: null,
      leaseExpiresAt: null,
    })
    .where(heldBy(row, workerId))
}

function heldBy(row: RotationRow, workerId: string) {
  return and(
    eq(tenantDataKeyRotationTable.id, row.id),
    eq(tenantDataKeyRotationTable.status, "running"),
    eq(tenantDataKeyRotationTable.leaseOwner, workerId),
  )
}

const FenceRow = z.object({ held: z.boolean() })

async function holdsRotation(tx: TenantTx, row: RotationRow, settings: Settings): Promise<boolean> {
  const [fence] = Array.from(
    await tx.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM ${tenantDataKeyRotationTable} r
        WHERE r."id" = ${row.id} AND r."status" = 'running' AND r."lease_owner" = ${settings.workerId}
        FOR SHARE
      ) AND EXISTS (
        SELECT 1 FROM ${tenantDataKeyVersionTable} v
        WHERE v."tenant_id" = ${row.tenantId} AND v."version" = ${row.toVersion} AND v."state" = 'active'
        FOR SHARE
      ) AS "held"
    `),
  )
  return FenceRow.safeParse(fence).data?.held === true
}

const QuietRow = z.object({ quiet_over: z.boolean(), quiet_ends: z.coerce.date() })

async function quietPeriod(tx: TenantTx, row: RotationRow, settings: Settings) {
  const [quiet] = Array.from(
    await tx.execute(sql`
      UPDATE ${tenantDataKeyRotationTable}
      SET "resealed_at" = COALESCE("resealed_at", now())
      WHERE "id" = ${row.id}
      RETURNING now() >= "resealed_at" + make_interval(secs => ${settings.quietMs / 1000}) AS "quiet_over",
        "resealed_at" + make_interval(secs => ${settings.quietMs / 1000}) AS "quiet_ends"
    `),
  )
  return QuietRow.parse(quiet)
}

async function retire(tx: TenantTx, row: RotationRow, found: Census, workerId: string): Promise<readonly number[]> {
  const retired = await tx
    .update(tenantDataKeyVersionTable)
    .set({ state: "retired", wrappedDek: null, retiredAt: sqlNow() })
    .where(
      and(
        eq(tenantDataKeyVersionTable.tenantId, row.tenantId),
        eq(tenantDataKeyVersionTable.state, "retiring"),
        lt(tenantDataKeyVersionTable.version, row.toVersion),
      ),
    )
    .returning({ version: tenantDataKeyVersionTable.version })
  const versions = retired.map((entry) => entry.version).sort((left, right) => left - right)
  if (versions.includes(LEGACY_KEY_VERSION)) {
    await tx
      .update(tenantDataKeyTable)
      .set({ wrappedDek: RETIRED_WRAPPED_KEY })
      .where(eq(tenantDataKeyTable.tenantId, row.tenantId))
  }
  const totals = totalsOf(found.families)
  await tx
    .update(tenantDataKeyRotationTable)
    .set({
      status: "completed",
      completedAt: sqlNow(),
      updatedAt: sqlNow(),
      progress: { families: { ...found.families }, unregistered: [] },
      resealedCount: totals.resealed,
      remainingCount: 0,
      unreadableCount: 0,
      blockedReason: null,
      leaseOwner: null,
      leaseExpiresAt: null,
    })
    .where(heldBy(row, workerId))
  return versions
}

async function releaseInterrupted(row: RotationRow, settings: Settings): Promise<void> {
  await withSystemRlsBypass((tx) =>
    tx
      .update(tenantDataKeyRotationTable)
      .set({
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: sqlNow(),
        nextRunAt: new Date(now().getTime() + settings.retryMs),
      })
      .where(
        and(eq(tenantDataKeyRotationTable.id, row.id), eq(tenantDataKeyRotationTable.leaseOwner, settings.workerId)),
      ),
  )
}

async function recordFamilyBlock(row: RotationRow, reason: RotationBlockedReason, settings: Settings): Promise<void> {
  await runInTenantRlsScope(row.tenantId, (tx) =>
    tx
      .update(tenantDataKeyRotationTable)
      .set({
        blockedReason: reason,
        updatedAt: sqlNow(),
        nextRunAt: new Date(now().getTime() + settings.retryMs),
        leaseOwner: null,
        leaseExpiresAt: null,
      })
      .where(eq(tenantDataKeyRotationTable.id, row.id)),
  )
  if (row.blockedReason !== reason) {
    await auditLogDataKeyRotation({
      tenantId: row.tenantId,
      action: "data_key_rotation_blocked",
      rotationId: row.id,
      details: { reason, fromVersion: row.fromVersion, toVersion: row.toVersion },
    })
  }
}

type Settlement =
  | { readonly kind: "completed"; readonly retired: readonly number[]; readonly found: Census }
  | { readonly kind: "busy" }
  | {
      readonly kind: "pending" | "waiting" | "blocked"
      readonly found: Census
      readonly reason: RotationBlockedReason | null
    }

async function settle(
  row: RotationRow,
  descriptors: readonly SealedFieldFamilyDescriptor[],
  pass: PassResult,
  settings: Settings,
): Promise<Settlement> {
  return runInTenantRlsScope(row.tenantId, async (tx): Promise<Settlement> => {
    if (!(await holdsRotation(tx, row, settings))) return { kind: "busy" }
    const found = await census(tx, row, descriptors, pass)
    const reason = blockedReasonOf(found)
    const clear = reason === null && totalsOf(found.families).remaining === 0
    const quiet = clear ? await quietPeriod(tx, row, settings) : null
    if (quiet?.quiet_over) {
      return { kind: "completed", retired: await retire(tx, row, found, settings.workerId), found }
    }
    const retryAt = new Date(now().getTime() + settings.retryMs)
    await recordProgress(tx, row, found, reason, quiet ? quiet.quiet_ends : retryAt, settings.workerId)
    if (reason) return { kind: "blocked", found, reason }
    return { kind: clear ? "waiting" : "pending", found, reason }
  })
}

async function auditSettlement(row: RotationRow, settlement: Settlement, pass: PassResult): Promise<void> {
  if (settlement.kind === "busy") return
  const totals = totalsOf(settlement.found.families)
  if (settlement.kind === "completed") {
    clearTenantDekCache(row.tenantId)
    await auditLogDataKeyRotation({
      tenantId: row.tenantId,
      action: "data_key_rotation_completed",
      rotationId: row.id,
      details: {
        fromVersion: row.fromVersion,
        toVersion: row.toVersion,
        retiredVersions: [...settlement.retired],
        resealed: totals.resealed,
        families: Object.keys(settlement.found.families).length,
      },
    })
    return
  }
  if (settlement.kind === "blocked" && row.blockedReason !== settlement.reason) {
    await auditLogDataKeyRotation({
      tenantId: row.tenantId,
      action: "data_key_rotation_blocked",
      rotationId: row.id,
      details: {
        reason: settlement.reason,
        unreadable: totals.unreadable,
        families: Object.entries(settlement.found.families)
          .filter(([, family]) => family.unreadable > 0)
          .map(([family]) => family),
        unregisteredColumns: settlement.found.unregistered.map((column) => `${column.table}.${column.column}`),
      },
    })
  }
  if (pass.resealed > 0) {
    await auditLogDataKeyRotation({
      tenantId: row.tenantId,
      action: "data_key_rotation_progress",
      rotationId: row.id,
      details: { resealed: pass.resealed, totalResealed: totals.resealed, remaining: totals.remaining },
    })
  }
}

async function runClaimed(row: RotationRow, settings: Settings): Promise<RotationRunOutcome> {
  const families = await settings.loadFamilies()
  if (families.kind === "blocked") {
    await recordFamilyBlock(row, families.reason, settings)
    return "blocked"
  }
  const target: TenantDataKey = {
    version: row.toVersion,
    dekHex: await tenantDataKeyForVersion(row.tenantId, row.toVersion),
  }
  const pass = await resealPass(row, families.descriptors, target, settings)
  if (pass.interrupted) return "interrupted"
  const settlement = await settle(row, families.descriptors, pass, settings)
  await auditSettlement(row, settlement, pass)
  return settlement.kind
}

export async function runDataKeyRotation(
  rotationId: string,
  options: RotationRunOptions = {},
): Promise<RotationRunOutcome> {
  const settings = settingsFor(options)
  const row = await claimRotationLease(rotationId, settings.workerId, settings.leaseMs)
  if (!row) return "busy"
  try {
    return await runClaimed(row, settings)
  } catch (error) {
    logger.error("tenant data key rotation run failed", {
      security: true,
      event: "tenant_key_rotation_run_failed",
      tenantId: row.tenantId,
      rotationId: row.id,
      errorName: errorNameOf(error),
    })
    await releaseInterrupted(row, settings)
    throw error
  }
}
