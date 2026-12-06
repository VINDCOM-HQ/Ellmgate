import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, eq, max, sql } from "drizzle-orm"
import { z } from "zod"
import { runInTenantRlsScope } from "#db"
import { tenantDataKeyRotationTable, tenantDataKeyTable, tenantDataKeyVersionTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { consoleInstancesBelow } from "#lib/server/console-instance.ts"
import { LEGACY_KEY_VERSION, MAX_KEY_VERSION } from "#lib/server/envelope.ts"
import { getKeyProvider } from "#lib/server/key-provider.ts"
import { logger } from "#lib/server/server-logger.ts"
import { clearTenantDekCache, RETIRED_WRAPPED_KEY } from "#lib/server/tenant-dek.ts"
import { uuidV7 } from "./job-id"
import type { TenantTx } from "./reseal"
import { rotationView, type RotationView } from "./progress"

export const DATA_KEY_RING_SCHEMA_VERSION = 282

type RefusalReason =
  | "console_instance_outdated"
  | "tenant_key_missing"
  | "tenant_key_unreadable"
  | "job_in_progress"
  | "tenant_key_versions_exhausted"

const REFUSALS: Readonly<Record<RefusalReason, { readonly status: number; readonly message: string }>> = {
  console_instance_outdated: {
    status: 409,
    message:
      "A console instance that predates the data key ring has reported in the last 15 minutes. Upgrade or stop every older console instance before rotating the data key",
  },
  tenant_key_missing: { status: 409, message: "This tenant has no data key to rotate" },
  tenant_key_unreadable: { status: 409, message: "The tenant data key cannot be read, so rotation was refused" },
  job_in_progress: {
    status: 409,
    message: "A data key rotation is already in progress. Wait for it to finish before starting another",
  },
  tenant_key_versions_exhausted: { status: 409, message: "No further data key versions are available" },
}

const UNIQUE_VIOLATION = "23505"

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

type RefusalDetails = Readonly<Record<string, string | number>>

function refuse(tenantId: string, reason: RefusalReason, cause?: unknown, details?: RefusalDetails): ApiError {
  logger.error("tenant key rotation refused", {
    security: true,
    event: "tenant_key_rotation_refused",
    tenantId,
    reason,
    ...(cause === undefined ? {} : { errorName: errorNameOf(cause) }),
  })
  const refusal = REFUSALS[reason]
  return new ApiError(refusal.status, refusal.message, reason, details ? { details } : undefined)
}

function jobInProgress(tenantId: string, runningJobId?: string): ApiError {
  return refuse(tenantId, "job_in_progress", undefined, runningJobId ? { jobId: runningJobId } : undefined)
}

async function refuseWhileOlderConsolesReport(tenantId: string): Promise<void> {
  const outdated = await consoleInstancesBelow(DATA_KEY_RING_SCHEMA_VERSION)
  const oldest = outdated[0]
  if (!oldest) return
  throw refuse(tenantId, "console_instance_outdated", undefined, {
    requiredSchemaVersion: DATA_KEY_RING_SCHEMA_VERSION,
    reportedSchemaVersion: oldest.schemaVersion,
    instances: outdated.length,
  })
}

function startedByUser(startedBy: string | null): string | null {
  const parsed = z.uuid().safeParse(startedBy)
  return parsed.success ? parsed.data : null
}

function randomDekHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  const causeCode = (error as { cause?: { code?: unknown } } | null)?.cause?.code
  return code === UNIQUE_VIOLATION || causeCode === UNIQUE_VIOLATION
}

async function adoptLegacyKey(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${tenantDataKeyVersionTable} ("tenant_id", "version", "provider", "wrapped_dek", "state", "created_at")
    SELECT k."tenant_id", ${LEGACY_KEY_VERSION}, k."provider", k."wrapped_dek", 'active', k."created_at"
    FROM ${tenantDataKeyTable} k
    WHERE k."tenant_id" = ${tenantId}
      AND k."wrapped_dek" <> ${RETIRED_WRAPPED_KEY}
      AND NOT EXISTS (SELECT 1 FROM ${tenantDataKeyVersionTable} v WHERE v."tenant_id" = ${tenantId})
    ON CONFLICT DO NOTHING
  `)
}

async function activeWrappedKey(tx: TenantTx, tenantId: string) {
  const [active] = await tx
    .select({ version: tenantDataKeyVersionTable.version, wrappedDek: tenantDataKeyVersionTable.wrappedDek })
    .from(tenantDataKeyVersionTable)
    .where(and(eq(tenantDataKeyVersionTable.tenantId, tenantId), eq(tenantDataKeyVersionTable.state, "active")))
    .limit(1)
  return active?.wrappedDek ? { version: active.version, wrappedDek: active.wrappedDek } : null
}

async function nextVersion(tx: TenantTx, tenantId: string): Promise<number> {
  const [row] = await tx
    .select({ highest: max(tenantDataKeyVersionTable.version) })
    .from(tenantDataKeyVersionTable)
    .where(eq(tenantDataKeyVersionTable.tenantId, tenantId))
  return (row?.highest ?? LEGACY_KEY_VERSION) + 1
}

async function runningRotationId(tx: TenantTx, tenantId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: tenantDataKeyRotationTable.id })
    .from(tenantDataKeyRotationTable)
    .where(and(eq(tenantDataKeyRotationTable.tenantId, tenantId), eq(tenantDataKeyRotationTable.status, "running")))
    .limit(1)
  return row?.id ?? null
}

async function lockRing(tx: TenantTx, tenantId: string): Promise<boolean> {
  const [row] = await tx
    .select({ tenantId: tenantDataKeyTable.tenantId })
    .from(tenantDataKeyTable)
    .where(eq(tenantDataKeyTable.tenantId, tenantId))
    .for("update")
  return Boolean(row)
}

async function switchActiveKey(
  tx: TenantTx,
  tenantId: string,
  startedBy: string | null,
  replacement: { readonly provider: string; readonly wrappedDek: string },
): Promise<RotationView> {
  if (!(await lockRing(tx, tenantId))) throw refuse(tenantId, "tenant_key_missing")
  const running = await runningRotationId(tx, tenantId)
  if (running) throw jobInProgress(tenantId, running)
  await adoptLegacyKey(tx, tenantId)
  const active = await activeWrappedKey(tx, tenantId)
  if (!active) throw refuse(tenantId, "tenant_key_missing")
  await getKeyProvider()
    .unwrapDek(active.wrappedDek, tenantId)
    .catch((cause: unknown) => {
      throw refuse(tenantId, "tenant_key_unreadable", cause)
    })
  const version = await nextVersion(tx, tenantId)
  if (version > MAX_KEY_VERSION) throw refuse(tenantId, "tenant_key_versions_exhausted")
  await tx
    .update(tenantDataKeyVersionTable)
    .set({ state: "retiring" })
    .where(and(eq(tenantDataKeyVersionTable.tenantId, tenantId), eq(tenantDataKeyVersionTable.state, "active")))
  await tx.insert(tenantDataKeyVersionTable).values({
    tenantId,
    version,
    provider: replacement.provider,
    wrappedDek: replacement.wrappedDek,
    state: "active",
    createdAt: sqlNow(),
  })
  await tx
    .update(tenantDataKeyTable)
    .set({ activeVersion: version, rotatedAt: sqlNow() })
    .where(eq(tenantDataKeyTable.tenantId, tenantId))
  const [rotation] = await tx
    .insert(tenantDataKeyRotationTable)
    .values({
      id: uuidV7(),
      tenantId,
      fromVersion: active.version,
      toVersion: version,
      startedBy: startedByUser(startedBy),
      startedAt: sqlNow(),
      updatedAt: sqlNow(),
      nextRunAt: sqlNow(),
    })
    .returning()
  if (!rotation) throw new Error("Data key rotation was not recorded")
  return rotationView(rotation)
}

export async function startTenantDataKeyRotation(tenantId: string, startedBy: string | null): Promise<RotationView> {
  const running = await runInTenantRlsScope(tenantId, (tx) => runningRotationId(tx, tenantId))
  if (running) throw jobInProgress(tenantId, running)
  await refuseWhileOlderConsolesReport(tenantId)
  const provider = getKeyProvider()
  const wrappedDek = await provider.wrapDek(randomDekHex(), tenantId)
  try {
    const started = await runInTenantRlsScope(tenantId, (tx) =>
      switchActiveKey(tx, tenantId, startedBy, { provider: provider.id, wrappedDek }),
    )
    clearTenantDekCache(tenantId)
    return started
  } catch (error) {
    if (isUniqueViolation(error)) throw jobInProgress(tenantId)
    throw error
  }
}
