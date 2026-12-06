import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, isNull } from "drizzle-orm"
import { sessionExportTable } from "#schema"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { ApiError, parseInput } from "#lib/server/api-utils.ts"
import { EDITION_REFUSAL } from "#lib/server/enterprise/errors.ts"
import { canAccessExport, parseExportId, type ExportAction } from "./access"
import { replaceGrants, resolveGrants } from "./grants"
import { denyAsNotFound, record, type ExportRequestContext } from "./http"
import { assertExpiryWithinPolicy } from "./policy"
import { inTenant, loadExportWithGrants, selectExport, toPurpose, toRecord, type ExportRow } from "./store"
import type { StoredGrant } from "./grants"

async function authorise(
  ctx: ExportRequestContext,
  rawId: string | undefined,
  action: ExportAction,
): Promise<{ exportId: string; row: ExportRow; grants: StoredGrant[]; via: "owner" | "admin" | "grant" | null }> {
  const exportId = parseExportId(rawId)
  const loaded = await loadExportWithGrants(ctx.auth.tenantId, exportId)
  if (!loaded) return denyAsNotFound(ctx, action, exportId)
  const decision = canAccessExport(ctx.actor, toRecord(loaded.row), loaded.grants, action, ctx.policy, ctx.now)
  if (!decision.allowed) return denyAsNotFound(ctx, action, exportId)
  return { exportId, row: loaded.row, grants: loaded.grants, via: decision.via }
}

function scoped(tenantId: string, exportId: string) {
  return and(eq(sessionExportTable.tenantId, tenantId), eq(sessionExportTable.id, exportId))
}

export async function patchExport(ctx: ExportRequestContext, rawId: string | undefined, body: unknown) {
  const { exportId, row, via } = await authorise(ctx, rawId, "update")
  const patch = parseInput(SessionExport.PatchRequest, body)
  const purpose = toPurpose(row.purpose)
  const grants =
    patch.audience === undefined
      ? undefined
      : await resolveGrants({
          tenantId: ctx.auth.tenantId,
          ownerUserId: row.ownerUserId,
          purpose,
          audience: patch.audience,
          policy: ctx.policy,
        })
  const expiresAt = patch.expiresAt === undefined ? undefined : new Date(patch.expiresAt)
  if (expiresAt) assertExpiryWithinPolicy(ctx.policy, purpose, row.createdAt, expiresAt, ctx.now)

  await inTenant(ctx.auth.tenantId, async (tx) => {
    await tx
      .update(sessionExportTable)
      .set({
        ...(expiresAt ? { expiresAt } : {}),
        ...(patch.tag !== undefined ? { tag: patch.tag } : {}),
        updatedAt: new Date(),
      })
      .where(scoped(ctx.auth.tenantId, exportId))
    if (grants) await replaceGrants(tx, ctx.auth.tenantId, exportId, grants)
  })
  const changed = Object.entries(patch)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
  await record(ctx, "update", 200, exportId, { via, changed, ...(grants ? { grantCount: grants.length } : {}) })
  return { id: exportId, updated: changed }
}

export async function revokeExport(
  ctx: ExportRequestContext,
  rawId: string | undefined,
): Promise<SessionExportApi.Revocation> {
  const exportId = parseExportId(rawId)
  const loaded = await loadExportWithGrants(ctx.auth.tenantId, exportId)
  if (!loaded) return denyAsNotFound(ctx, "revoke", exportId)
  const exportRecord = toRecord(loaded.row)
  const manager = canAccessExport(ctx.actor, { ...exportRecord, revokedAt: null }, [], "revoke", ctx.policy, ctx.now)
  if (!manager.allowed) return denyAsNotFound(ctx, "revoke", exportId)
  if (loaded.row.revokedAt) {
    return { id: exportId, revoked: true, revokedAt: loaded.row.revokedAt.toISOString() }
  }
  const revokedAt = new Date(nowMs())
  await inTenant(ctx.auth.tenantId, (tx) =>
    tx
      .update(sessionExportTable)
      .set({ revokedAt, revokedBy: ctx.actor.userId, updatedAt: revokedAt })
      .where(and(scoped(ctx.auth.tenantId, exportId), isNull(sessionExportTable.revokedAt))),
  )
  await record(ctx, "revoke", 200, exportId, { via: manager.via })
  return { id: exportId, revoked: true, revokedAt: revokedAt.toISOString() }
}

export async function deleteExport(ctx: ExportRequestContext, rawId: string | undefined): Promise<void> {
  const { exportId, row, via } = await authorise(ctx, rawId, "delete")
  if (row.legalHold) {
    await record(ctx, "denied", 409, exportId, { attempted: "delete", reason: "legal_hold" })
    throw new ApiError(409, "This session export is on legal hold and cannot be deleted", "legal_hold")
  }
  await inTenant(ctx.auth.tenantId, async (tx) => {
    const current = await selectExport(tx, ctx.auth.tenantId, exportId)
    if (current?.legalHold) {
      throw new ApiError(409, "This session export is on legal hold and cannot be deleted", "legal_hold")
    }
    await tx
      .delete(sessionExportTable)
      .where(and(scoped(ctx.auth.tenantId, exportId), eq(sessionExportTable.legalHold, false)))
  })
  await record(ctx, "delete", 204, exportId, { via, purpose: row.purpose })
}

export async function setLegalHold(ctx: ExportRequestContext, rawId: string | undefined, body: unknown) {
  if (!ctx.edition.enterprise) {
    await record(ctx, "denied", 403, undefined, { attempted: "legal_hold", reason: "license_required" })
    throw new ApiError(403, "Legal hold requires the Enterprise edition", "license_required", EDITION_REFUSAL)
  }
  const { exportId, via } = await authorise(ctx, rawId, "legal_hold")
  const { hold } = parseInput(SessionExport.LegalHoldRequest, body)
  const now = new Date(nowMs())
  await inTenant(ctx.auth.tenantId, (tx) =>
    tx
      .update(sessionExportTable)
      .set({
        legalHold: hold,
        legalHoldSetAt: hold ? now : null,
        legalHoldSetBy: hold ? ctx.actor.userId : null,
        updatedAt: now,
      })
      .where(scoped(ctx.auth.tenantId, exportId)),
  )
  await record(ctx, hold ? "legal_hold_set" : "legal_hold_released", 200, exportId, { via, legalHold: hold })
  return { id: exportId, legalHold: hold }
}
