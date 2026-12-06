import { randomUUID } from "node:crypto"
import { and, asc, count, eq, gt, ne, sql } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  auditTrailTable,
  enrollmentActivationTable,
  enrollmentUserKeyBlockTable,
  enrollmentUserKeyTable,
  userTable,
} from "#schema"
import { isDeadlock, uniqueViolation } from "./pg-errors"
import { auditRow, systemActor } from "./user-key-audit"
import { provisionAgentCaller } from "#lib/server/agent-caller.ts"
import type { PersistInput, PersistRefusal, PersistResult, RegisterActivation } from "./user-key-register-service"
import { signAuditRow, signAuditRows } from "#lib/server/audit-signing.ts"

export type Tx = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

type StoredInput = Omit<PersistInput, "user"> & { readonly userId: string }

export const MAX_ACTIVE_KEYS_PER_USER = 3

const HOUR_MS = 3_600_000
const THUMBPRINT_INDEX = "enrollment_user_key_thumbprint_idx"
const MAX_ATTEMPTS = 3

class PersistRefused extends Error {
  constructor(readonly reason: PersistRefusal) {
    super(reason)
    this.name = "PersistRefused"
  }
}

class ConcurrentChange extends Error {
  constructor() {
    super("A user key changed while the registration was in progress")
    this.name = "ConcurrentChange"
  }
}

export async function findRegisterActivation(enrollmentId: string): Promise<RegisterActivation | null> {
  const [row] = await db()
    .select({
      id: enrollmentActivationTable.id,
      tenantId: enrollmentActivationTable.tenantId,
      status: enrollmentActivationTable.status,
      deviceKeyThumbprint: enrollmentActivationTable.deviceKeyThumbprint,
      makPub: enrollmentActivationTable.makPub,
      revokedAt: enrollmentActivationTable.revokedAt,
      scope: enrollmentActivationTable.scope,
    })
    .from(enrollmentActivationTable)
    .where(eq(enrollmentActivationTable.id, enrollmentId))
    .limit(1)
  return row ? { ...row, makPub: row.makPub ? { ...row.makPub } : null } : null
}

export async function isUserKeyBlocked(activationId: string, userId: string): Promise<boolean> {
  const [row] = await db()
    .select({ userId: enrollmentUserKeyBlockTable.userId })
    .from(enrollmentUserKeyBlockTable)
    .where(
      and(eq(enrollmentUserKeyBlockTable.activationId, activationId), eq(enrollmentUserKeyBlockTable.userId, userId)),
    )
    .limit(1)
  return row !== undefined
}

export async function userKeyThumbprintInUse(thumbprint: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: enrollmentUserKeyTable.id })
    .from(enrollmentUserKeyTable)
    .where(eq(enrollmentUserKeyTable.keyThumbprint, thumbprint))
    .limit(1)
  return row !== undefined
}

async function lockActivation(tx: Tx, input: Pick<PersistInput, "tenantId" | "activationId">) {
  const [row] = await tx
    .select({ status: enrollmentActivationTable.status, userKeyCap: enrollmentActivationTable.userKeyCap })
    .from(enrollmentActivationTable)
    .where(
      and(eq(enrollmentActivationTable.id, input.activationId), eq(enrollmentActivationTable.tenantId, input.tenantId)),
    )
    .for("update")
    .limit(1)
  if (!row || row.status !== "active") throw new PersistRefused("activation_inactive")
  return row
}

async function assertAdmissible(tx: Tx, input: StoredInput): Promise<void> {
  const [block] = await tx
    .select({ userId: enrollmentUserKeyBlockTable.userId })
    .from(enrollmentUserKeyBlockTable)
    .where(
      and(
        eq(enrollmentUserKeyBlockTable.activationId, input.activationId),
        eq(enrollmentUserKeyBlockTable.userId, input.userId),
      ),
    )
    .limit(1)
  if (block) throw new PersistRefused("blocked")
  const [user] = await tx
    .select({ suspendedAt: userTable.suspendedAt })
    .from(userTable)
    .where(and(eq(userTable.id, input.userId), eq(userTable.tenantId, input.tenantId)))
    .for("share")
    .limit(1)
  if (!user || user.suspendedAt) throw new PersistRefused("suspended")
}

async function activeTupleKey(tx: Tx, input: StoredInput): Promise<string | null> {
  const t = enrollmentUserKeyTable
  const [row] = await tx
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.activationId, input.activationId),
        eq(t.userId, input.userId),
        eq(t.osAccount, input.osAccount),
        eq(t.status, "active"),
      ),
    )
    .limit(1)
  return row?.id ?? null
}

async function activeCount(tx: Tx, input: StoredInput, scope: "activation" | "user"): Promise<number> {
  const t = enrollmentUserKeyTable
  const [row] = await tx
    .select({ value: count() })
    .from(t)
    .where(
      and(
        eq(t.activationId, input.activationId),
        eq(t.status, "active"),
        scope === "user" ? eq(t.userId, input.userId) : undefined,
      ),
    )
  return Number(row?.value ?? 0)
}

async function evictionCandidate(tx: Tx, activationId: string, keep: string | null): Promise<string | null> {
  const t = enrollmentUserKeyTable
  const [row] = await tx
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.activationId, activationId),
        eq(t.status, "active"),
        eq(t.binding, "asserted"),
        keep ? ne(t.id, keep) : undefined,
      ),
    )
    .orderBy(asc(sql`COALESCE(${t.lastSeenAt}, ${t.createdAt})`), asc(t.id))
    .limit(1)
  return row?.id ?? null
}

async function recordCapReached(input: PersistInput, cap: number): Promise<void> {
  await withTenantDbTransaction(input.tenantId, async (tx) => {
    const [recent] = await tx
      .select({ id: auditTrailTable.id })
      .from(auditTrailTable)
      .where(
        and(
          eq(auditTrailTable.tenantId, input.tenantId),
          eq(auditTrailTable.action, "enrollment_user_key_cap_reached"),
          eq(auditTrailTable.resourceId, input.activationId),
          gt(auditTrailTable.createdAt, new Date(input.now.getTime() - HOUR_MS)),
        ),
      )
      .limit(1)
    if (recent) return
    await tx.insert(auditTrailTable).values(
      await signAuditRow(
        auditRow({
          tenantId: input.tenantId,
          actor: systemActor(input.clientAddress),
          action: "enrollment_user_key_cap_reached",
          resource: "enrollment_activation",
          resourceId: input.activationId,
          details: { cap, incomingBinding: input.binding },
        }),
      ),
    )
  })
}

async function closeActive(tx: Tx, id: string, reason: "superseded" | "cap_evicted", now: Date): Promise<void> {
  const t = enrollmentUserKeyTable
  const closed = await tx
    .update(t)
    .set({
      status: reason === "superseded" ? "superseded" : "revoked",
      statusReason: reason,
      closedAt: now,
    })
    .where(and(eq(t.id, id), eq(t.status, "active")))
    .returning({ id: t.id })
  if (closed.length === 0) throw new ConcurrentChange()
}

async function insertKey(tx: Tx, input: StoredInput, previous: string | null, evicted: string | null): Promise<string> {
  const id = randomUUID()
  const t = enrollmentUserKeyTable
  if (previous) await closeActive(tx, previous, "superseded", input.now)
  if (evicted) await closeActive(tx, evicted, "cap_evicted", input.now)
  await tx.insert(t).values({
    id,
    tenantId: input.tenantId,
    activationId: input.activationId,
    userId: input.userId,
    osAccount: input.osAccount,
    keyPub: input.keyPub,
    keyThumbprint: input.keyThumbprint,
    binding: input.binding,
    status: "active",
    attestedAt: input.attestedAt,
    lastSeenAt: input.now,
    platform: input.platform,
    agentVersion: input.agentVersion,
    createdAt: input.now,
  })
  if (previous) await tx.update(t).set({ supersededBy: id }).where(eq(t.id, previous))
  return id
}

async function auditRegistration(
  tx: Tx,
  input: StoredInput,
  ids: { readonly id: string; readonly previous: string | null; readonly evicted: string | null },
): Promise<void> {
  const actor = systemActor(input.clientAddress)
  const row = (
    action: Parameters<typeof auditRow>[0]["action"],
    resourceId: string,
    details: Record<string, unknown>,
  ) => auditRow({ tenantId: input.tenantId, actor, action, resource: "enrollment_user_key", resourceId, details })
  const rows = [
    row("enrollment_user_key_register", ids.id, {
      activationId: input.activationId,
      userId: input.userId,
      binding: input.binding,
      keyThumbprint: input.keyThumbprint,
      supersedes: ids.previous,
      reportedPlatform: input.platform,
    }),
    ...(ids.previous
      ? [row("enrollment_user_key_supersede", ids.previous, { activationId: input.activationId, supersededBy: ids.id })]
      : []),
    ...(ids.evicted
      ? [row("enrollment_user_key_revoke", ids.evicted, { activationId: input.activationId, reason: "cap_evicted" })]
      : []),
  ]
  await tx.insert(auditTrailTable).values(await signAuditRows(rows))
}

type CapDecision = { readonly evict: string | null } | { readonly refusedAt: number }

async function capDecision(tx: Tx, input: StoredInput, cap: number, previous: string | null): Promise<CapDecision> {
  const remaining = (await activeCount(tx, input, "activation")) - (previous ? 1 : 0)
  if (remaining < cap) return { evict: null }
  if (input.binding !== "machine_attested") return { refusedAt: cap }
  const victim = await evictionCandidate(tx, input.activationId, previous)
  return victim ? { evict: victim } : { refusedAt: cap }
}

type StoreOutcome =
  | { readonly kind: "capped"; readonly cap: number }
  | { readonly kind: "stored"; readonly id: string; readonly previous: string | null; readonly userId: string }

async function storedInput(tx: Tx, input: PersistInput): Promise<StoredInput> {
  const { user, ...rest } = input
  if (user.kind === "existing") return { ...rest, userId: user.id }
  const created = await provisionAgentCaller(input.tenantId, { subject: user.subject, email: user.email }, tx)
  return { ...rest, userId: created.id }
}

function storeOnce(persist: PersistInput): Promise<StoreOutcome> {
  return withTenantDbTransaction(persist.tenantId, async (tx): Promise<StoreOutcome> => {
    const activation = await lockActivation(tx, persist)
    const input = await storedInput(tx, persist)
    await assertAdmissible(tx, input)
    const previous = await activeTupleKey(tx, input)
    const ownActive = (await activeCount(tx, input, "user")) - (previous ? 1 : 0)
    if (ownActive >= MAX_ACTIVE_KEYS_PER_USER) throw new PersistRefused("user_limit")
    const decision = await capDecision(tx, input, activation.userKeyCap ?? input.capDefault, previous)
    if ("refusedAt" in decision) return { kind: "capped", cap: decision.refusedAt }
    const id = await insertKey(tx, input, previous, decision.evict)
    await auditRegistration(tx, input, { id, previous, evicted: decision.evict })
    return { kind: "stored", id, previous, userId: input.userId }
  })
}

async function storeWithRetry(input: PersistInput, attempt = 1): Promise<StoreOutcome> {
  try {
    return await storeOnce(input)
  } catch (error) {
    const retryable =
      error instanceof ConcurrentChange ||
      isDeadlock(error) ||
      (uniqueViolation(error) !== null && !isThumbprintClash(error))
    if (retryable && attempt < MAX_ATTEMPTS) return storeWithRetry(input, attempt + 1)
    if (retryable) throw new PersistRefused("busy")
    throw error
  }
}

function isThumbprintClash(error: unknown): boolean {
  return uniqueViolation(error)?.constraint === THUMBPRINT_INDEX
}

export async function persistUserKey(input: PersistInput): Promise<PersistResult> {
  try {
    const outcome = await storeWithRetry(input)
    if (outcome.kind === "capped") {
      await recordCapReached(input, outcome.cap)
      return { ok: false, reason: "cap_reached" }
    }
    return { ok: true, userKeyId: outcome.id, supersedes: outcome.previous, userId: outcome.userId }
  } catch (error) {
    if (error instanceof PersistRefused) return { ok: false, reason: error.reason }
    if (isThumbprintClash(error)) return { ok: false, reason: "key_reused" }
    throw error
  }
}
