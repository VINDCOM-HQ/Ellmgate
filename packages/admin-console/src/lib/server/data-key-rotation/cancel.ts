import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { runInTenantRlsScope } from "#db"
import { tenantDataKeyRotationTable, tenantDataKeyTable, tenantDataKeyVersionTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { LEGACY_KEY_VERSION } from "#lib/server/envelope.ts"
import { logger } from "#lib/server/server-logger.ts"
import { clearTenantDekCache } from "#lib/server/tenant-dek.ts"
import type { TenantTx } from "./reseal"
import { rotationView, type RotationRow, type RotationView } from "./progress"

const CANCELLABLE_REASON = "tenant_secret_unreadable"

function notFound(): ApiError {
  return new ApiError(404, "The job was not found", "job_not_found")
}

function notCancellable(tenantId: string, rotationId: string, cause: string): ApiError {
  logger.warn("tenant key rotation cancel refused", {
    security: true,
    event: "tenant_key_rotation_cancel_refused",
    tenantId,
    rotationId,
    reason: cause,
  })
  return new ApiError(
    409,
    "Only a running rotation that is blocked by a stored value that cannot be opened can be cancelled",
    "rotation_not_cancellable",
  )
}

function cancelledByUser(cancelledBy: string | null): string | null {
  const parsed = z.uuid().safeParse(cancelledBy)
  return parsed.success ? parsed.data : null
}

async function lockRing(tx: TenantTx, tenantId: string): Promise<boolean> {
  const [row] = await tx
    .select({ tenantId: tenantDataKeyTable.tenantId })
    .from(tenantDataKeyTable)
    .where(eq(tenantDataKeyTable.tenantId, tenantId))
    .for("update")
  return Boolean(row)
}

async function lockRotation(tx: TenantTx, tenantId: string, rotationId: string): Promise<RotationRow | undefined> {
  const [row] = await tx
    .select()
    .from(tenantDataKeyRotationTable)
    .where(and(eq(tenantDataKeyRotationTable.id, rotationId), eq(tenantDataKeyRotationTable.tenantId, tenantId)))
    .for("update")
  return row
}

async function versionState(tx: TenantTx, tenantId: string, version: number) {
  const [row] = await tx
    .select({
      state: tenantDataKeyVersionTable.state,
      wrappedDek: tenantDataKeyVersionTable.wrappedDek,
      createdAt: tenantDataKeyVersionTable.createdAt,
    })
    .from(tenantDataKeyVersionTable)
    .where(and(eq(tenantDataKeyVersionTable.tenantId, tenantId), eq(tenantDataKeyVersionTable.version, version)))
    .for("update")
  return row
}

function setVersionState(tx: TenantTx, tenantId: string, version: number, state: "active" | "retiring") {
  return tx
    .update(tenantDataKeyVersionTable)
    .set({ state })
    .where(and(eq(tenantDataKeyVersionTable.tenantId, tenantId), eq(tenantDataKeyVersionTable.version, version)))
}

async function restorePreviousKey(tx: TenantTx, row: RotationRow): Promise<boolean> {
  const previous = await versionState(tx, row.tenantId, row.fromVersion)
  const replacement = await versionState(tx, row.tenantId, row.toVersion)
  const restorable =
    previous?.state === "retiring" &&
    Boolean(previous.wrappedDek) &&
    replacement?.state === "active" &&
    Boolean(replacement.wrappedDek)
  if (!previous || !restorable) return false
  await setVersionState(tx, row.tenantId, row.toVersion, "retiring")
  await setVersionState(tx, row.tenantId, row.fromVersion, "active")
  await tx
    .update(tenantDataKeyTable)
    .set({
      activeVersion: row.fromVersion,
      rotatedAt: row.fromVersion === LEGACY_KEY_VERSION ? null : previous.createdAt,
    })
    .where(eq(tenantDataKeyTable.tenantId, row.tenantId))
  return true
}

async function cancelLocked(
  tx: TenantTx,
  tenantId: string,
  rotationId: string,
  cancelledBy: string | null,
): Promise<RotationView> {
  if (!(await lockRing(tx, tenantId))) throw notFound()
  const row = await lockRotation(tx, tenantId, rotationId)
  if (!row) throw notFound()
  if (row.status !== "running") throw notCancellable(tenantId, rotationId, "not_running")
  if (row.blockedReason !== CANCELLABLE_REASON) throw notCancellable(tenantId, rotationId, "not_blocked_by_unreadable")
  if (!(await restorePreviousKey(tx, row))) throw notCancellable(tenantId, rotationId, "key_versions_changed")
  const [cancelled] = await tx
    .update(tenantDataKeyRotationTable)
    .set({
      status: "cancelled",
      cancelledAt: sqlNow(),
      cancelledBy: cancelledByUser(cancelledBy),
      updatedAt: sqlNow(),
      leaseOwner: null,
      leaseExpiresAt: null,
    })
    .where(and(eq(tenantDataKeyRotationTable.id, row.id), eq(tenantDataKeyRotationTable.status, "running")))
    .returning()
  if (!cancelled) throw new Error("Data key rotation cancellation was not recorded")
  return rotationView(cancelled)
}

export async function cancelTenantDataKeyRotation(
  tenantId: string,
  rotationId: string,
  cancelledBy: string | null,
): Promise<RotationView> {
  const cancelled = await runInTenantRlsScope(tenantId, (tx) => cancelLocked(tx, tenantId, rotationId, cancelledBy))
  clearTenantDekCache(tenantId)
  logger.info("tenant key rotation cancelled", {
    security: true,
    event: "tenant_key_rotation_cancelled",
    tenantId,
    rotationId,
    fromVersion: cancelled.fromVersion,
    toVersion: cancelled.toVersion,
  })
  return cancelled
}
