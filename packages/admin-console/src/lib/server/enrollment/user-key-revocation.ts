import { nowMs } from "@vindcom/admin-console-core/clock"
import { ConsoleChangeFields } from "#lib/server/console-change-fields.ts"
import { and, asc, eq, inArray, type SQL } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import {
  auditTrailTable,
  enrollmentActivationTable,
  enrollmentUserKeyBlockTable,
  enrollmentUserKeyTable,
  userTable,
} from "#schema"
import type { USER_KEY_STATUS_REASONS } from "#schema/enrollment-user-key.sql.ts"
import { adminActor, auditRow, systemActor, type AuditActor } from "./user-key-audit"
import { recordBotRevocation } from "#lib/server/enrollment/revocation-events.ts"
import type { Tx } from "./user-key-repository"
import { signAuditRow, signAuditRows } from "#lib/server/audit-signing.ts"

export type UserKeyCloseReason = (typeof USER_KEY_STATUS_REASONS)[number]

export type AdminActorRef = {
  readonly userUuid: string | null
  readonly auditId: string
  readonly email: string | null
  readonly clientAddress: string
}

export type ClosedKey = {
  readonly id: string
  readonly activationId: string
  readonly userId: string | null
  readonly keyThumbprint: string
}

type CloseInput = {
  readonly tenantId: string
  readonly filter: SQL
  readonly status: "revoked" | "expired" | "relinquished"
  readonly reason: UserKeyCloseReason
  readonly actor: AuditActor
  readonly closedBy: string | null
  readonly now: Date
  readonly details?: Record<string, unknown>
}

const AUDIT_CHUNK = 500

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  )
}

function actorFor(actor: AdminActorRef | null, clientAddress: string | null = null): AuditActor {
  return actor ? adminActor(actor) : systemActor(clientAddress)
}

export async function lockActivations(tx: Tx, tenantId: string, activationIds: readonly string[]): Promise<void> {
  if (activationIds.length === 0) return
  const a = enrollmentActivationTable
  await tx
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.tenantId, tenantId), inArray(a.id, [...activationIds])))
    .orderBy(asc(a.id))
    .for("update")
}

async function lockActivationsOfActiveKeys(tx: Tx, input: CloseInput): Promise<readonly string[]> {
  const t = enrollmentUserKeyTable
  const rows = await tx
    .selectDistinct({ activationId: t.activationId })
    .from(t)
    .where(and(eq(t.tenantId, input.tenantId), eq(t.status, "active"), input.filter))
  const activationIds = rows.map((row) => row.activationId)
  await lockActivations(tx, input.tenantId, activationIds)
  return activationIds
}

async function auditClosed(tx: Tx, input: CloseInput, closed: readonly ClosedKey[]): Promise<void> {
  const action = input.status === "expired" ? "enrollment_user_key_expire" : "enrollment_user_key_revoke"
  for (const chunk of chunks(closed, AUDIT_CHUNK)) {
    await tx.insert(auditTrailTable).values(
      await signAuditRows(
        chunk.map((key) =>
          auditRow({
            tenantId: input.tenantId,
            actor: input.actor,
            action,
            resource: "enrollment_user_key",
            resourceId: key.id,
            details: {
              activationId: key.activationId,
              userId: key.userId,
              keyThumbprint: key.keyThumbprint,
              reason: input.reason,
              ...input.details,
              change: ConsoleChangeFields.changeDetail("enrollment_user_key", { fields: ["status", "closedAt"] }),
            },
          }),
        ),
      ),
    )
  }
}

export async function closeUserKeysInTx(tx: Tx, input: CloseInput): Promise<ClosedKey[]> {
  await lockActivationsOfActiveKeys(tx, input)
  return closeKeys(tx, input)
}

function closeKeysUnaudited(tx: Tx, input: CloseInput): Promise<ClosedKey[]> {
  const t = enrollmentUserKeyTable
  return tx
    .update(t)
    .set({ status: input.status, statusReason: input.reason, closedAt: input.now, closedBy: input.closedBy })
    .where(and(eq(t.tenantId, input.tenantId), eq(t.status, "active"), input.filter))
    .returning({ id: t.id, activationId: t.activationId, userId: t.userId, keyThumbprint: t.keyThumbprint })
}

async function closeKeys(tx: Tx, input: CloseInput): Promise<ClosedKey[]> {
  const closed = await closeKeysUnaudited(tx, input)
  await auditClosed(tx, input, closed)
  return closed
}

export function revokeKeysOfActivationsInTx(
  tx: Tx,
  input: {
    readonly tenantId: string
    readonly activationIds: readonly string[]
    readonly reason: "machine_revoked" | "machine_unenrolled"
    readonly actor: AuditActor
    readonly closedBy: string | null
    readonly now: Date
  },
): Promise<ClosedKey[]> {
  if (input.activationIds.length === 0) return Promise.resolve([])
  return closeUserKeysInTx(tx, {
    tenantId: input.tenantId,
    filter: inArray(enrollmentUserKeyTable.activationId, [...input.activationIds]),
    status: "revoked",
    reason: input.reason,
    actor: input.actor,
    closedBy: input.closedBy,
    now: input.now,
  })
}

export type UserRevocation = {
  readonly tenantId: string
  readonly userId: string
  readonly reason: "user_suspended" | "user_deleted" | "idp_refused" | "admin"
  readonly actor: AuditActor
  readonly closedBy: string | null
  readonly now: Date
}

function userCloseInput(input: UserRevocation): CloseInput {
  return {
    tenantId: input.tenantId,
    filter: eq(enrollmentUserKeyTable.userId, input.userId),
    status: "revoked",
    reason: input.reason,
    actor: input.actor,
    closedBy: input.closedBy,
    now: input.now,
  }
}

export function revokeUserKeysForUserInTx(tx: Tx, input: UserRevocation): Promise<ClosedKey[]> {
  return closeUserKeysInTx(tx, userCloseInput(input))
}

async function closeKeysOnLockedActivations(tx: Tx, input: CloseInput): Promise<ClosedKey[]> {
  const locked = await lockActivationsOfActiveKeys(tx, input)
  if (locked.length === 0) return []
  const onLocked = and(input.filter, inArray(enrollmentUserKeyTable.activationId, [...locked]))
  return onLocked ? closeKeysUnaudited(tx, { ...input, filter: onLocked }) : []
}

export async function revokeUserKeysAroundUserLock(
  tx: Tx,
  input: UserRevocation,
  lockUser: () => Promise<void>,
): Promise<ClosedKey[]> {
  const close = userCloseInput(input)
  const first = await closeKeysOnLockedActivations(tx, close)
  await lockUser()
  const second = await closeKeysUnaudited(tx, close)
  const closed = [...first, ...second]
  await auditClosed(tx, close, closed)
  return closed
}

export async function revokeUserKeysForUser(input: {
  readonly tenantId: string
  readonly userId: string
  readonly reason: "user_suspended" | "user_deleted" | "idp_refused" | "admin"
  readonly actor: AdminActorRef | null
  readonly clientAddress?: string
  readonly now?: Date
}): Promise<number> {
  const closed = await withTenantDbTransaction(input.tenantId, (tx) =>
    revokeUserKeysForUserInTx(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      reason: input.reason,
      actor: actorFor(input.actor, input.clientAddress ?? null),
      closedBy: input.actor?.userUuid ?? null,
      now: input.now ?? new Date(nowMs()),
    }),
  )
  return closed.length
}

export type AdminRevokeResult =
  | { readonly found: false }
  | {
      readonly found: true
      readonly revoked: boolean
      readonly blocked: boolean
      readonly activationId: string
      readonly userId: string | null
    }

async function blockUser(
  tx: Tx,
  input: { readonly tenantId: string; readonly actor: AdminActorRef; readonly now: Date },
  key: { readonly id: string; readonly activationId: string; readonly userId: string },
): Promise<void> {
  await tx
    .insert(enrollmentUserKeyBlockTable)
    .values({
      tenantId: input.tenantId,
      activationId: key.activationId,
      userId: key.userId,
      blockedAt: input.now,
      blockedBy: input.actor.userUuid,
      sourceUserKeyId: key.id,
    })
    .onConflictDoNothing()
}

export async function revokeUserKeyByAdmin(input: {
  readonly tenantId: string
  readonly userKeyId: string
  readonly block: boolean
  readonly actor: AdminActorRef
  readonly now?: Date
}): Promise<AdminRevokeResult> {
  const now = input.now ?? new Date(nowMs())
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    const t = enrollmentUserKeyTable
    const [key] = await tx
      .select({ id: t.id, activationId: t.activationId, userId: t.userId })
      .from(t)
      .where(and(eq(t.tenantId, input.tenantId), eq(t.id, input.userKeyId)))
      .limit(1)
    if (!key) return { found: false }
    await lockActivations(tx, input.tenantId, [key.activationId])
    const blocking = input.block && key.userId !== null
    const filter =
      blocking && key.userId ? and(eq(t.activationId, key.activationId), eq(t.userId, key.userId)) : eq(t.id, key.id)
    const closed = await closeUserKeysInTx(tx, {
      tenantId: input.tenantId,
      filter: filter ?? eq(t.id, key.id),
      status: "revoked",
      reason: "admin",
      actor: adminActor(input.actor),
      closedBy: input.actor.userUuid,
      now,
      details: { block: input.block },
    })
    if (blocking && key.userId) await blockUser(tx, { ...input, now }, { ...key, userId: key.userId })
    return {
      found: true,
      revoked: closed.some((row) => row.id === key.id),
      blocked: blocking,
      activationId: key.activationId,
      userId: key.userId,
    }
  })
}

export async function clearUserKeyBlock(input: {
  readonly tenantId: string
  readonly activationId: string
  readonly userId: string
  readonly actor: AdminActorRef
}): Promise<boolean> {
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    const b = enrollmentUserKeyBlockTable
    await lockActivations(tx, input.tenantId, [input.activationId])
    const removed = await tx
      .delete(b)
      .where(and(eq(b.tenantId, input.tenantId), eq(b.activationId, input.activationId), eq(b.userId, input.userId)))
      .returning({ userId: b.userId })
    if (removed.length === 0) return false
    await tx.insert(auditTrailTable).values(
      await signAuditRow(
        auditRow({
          tenantId: input.tenantId,
          actor: adminActor(input.actor),
          action: "enrollment_user_key_block_clear",
          resource: "enrollment_activation",
          resourceId: input.activationId,
          details: {
            userId: input.userId,
            change: ConsoleChangeFields.changeDetail("enrollment_activation", { fields: ["userKeyBlock"] }),
          },
        }),
      ),
    )
    return true
  })
}

export async function deleteUserRevokingKeys(input: {
  readonly tenantId: string
  readonly userId: string
  readonly actor: AdminActorRef | null
  readonly now?: Date
}): Promise<boolean> {
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    const revocation: UserRevocation = {
      tenantId: input.tenantId,
      userId: input.userId,
      reason: "user_deleted",
      actor: actorFor(input.actor),
      closedBy: input.actor?.userUuid ?? null,
      now: input.now ?? new Date(nowMs()),
    }
    await revokeUserKeysAroundUserLock(tx, revocation, async () => {
      await tx
        .select({ id: userTable.id })
        .from(userTable)
        .where(and(eq(userTable.id, input.userId), eq(userTable.tenantId, input.tenantId)))
        .for("update")
    })
    const removed = await tx
      .delete(userTable)
      .where(and(eq(userTable.id, input.userId), eq(userTable.tenantId, input.tenantId)))
      .returning({ id: userTable.id })
    if (removed.length > 0) {
      await recordBotRevocation(input.tenantId, { kind: "user_offboarded", userId: input.userId }, tx)
    }
    return removed.length > 0
  })
}
