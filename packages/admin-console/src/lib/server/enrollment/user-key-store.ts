import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, exists, isNull, lt, or } from "drizzle-orm"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { db, withTenantDbTransaction } from "#db"
import { auditTrailTable, enrollmentActivationTable, enrollmentUserKeyTable } from "#schema"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { reserveNonce } from "./nonce-store"
import { auditRow, systemActor } from "./user-key-audit"
import { closeUserKeysInTx } from "./user-key-revocation"
import { isUserKeyBlocked } from "./user-key-repository"
import type { UserKeyProofDeps, UserKeyRecord } from "./user-key-proof"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

const LAST_SEEN_RESOLUTION_MS = 5 * 60_000

export async function findUserKeyRecord(userKeyId: string): Promise<UserKeyRecord | null> {
  const t = enrollmentUserKeyTable
  const a = enrollmentActivationTable
  const [row] = await db()
    .select({
      id: t.id,
      tenantId: t.tenantId,
      activationId: t.activationId,
      userId: t.userId,
      keyPub: t.keyPub,
      keyThumbprint: t.keyThumbprint,
      binding: t.binding,
      status: t.status,
      statusReason: t.statusReason,
      attestedAt: t.attestedAt,
      lastSeenAt: t.lastSeenAt,
      closedAt: t.closedAt,
      activationStatus: a.status,
      activationRevokedAt: a.revokedAt,
      makPub: a.makPub,
      makThumbprint: a.makThumbprint,
      deviceKeyThumbprint: a.deviceKeyThumbprint,
    })
    .from(t)
    .innerJoin(a, and(eq(a.id, t.activationId), eq(a.tenantId, t.tenantId)))
    .where(eq(t.id, userKeyId))
    .limit(1)
  if (!row) return null
  const { activationStatus, activationRevokedAt, makPub, makThumbprint, deviceKeyThumbprint, ...key } = row
  return {
    ...key,
    activation: {
      status: activationStatus,
      revokedAt: activationRevokedAt,
      makPub: makPub ? { ...makPub } : null,
      makThumbprint,
      deviceKeyThumbprint,
    },
  }
}

async function revokeForSubjectMismatch(
  key: UserKeyRecord,
  callerUserId: string | null,
  clientAddress: string,
): Promise<void> {
  const now = new Date(nowMs())
  const actor = systemActor(clientAddress)
  await withTenantDbTransaction(key.tenantId, async (tx) => {
    await closeUserKeysInTx(tx, {
      tenantId: key.tenantId,
      filter: eq(enrollmentUserKeyTable.id, key.id),
      status: "revoked",
      reason: "subject_mismatch",
      actor,
      closedBy: null,
      now,
    })
    await tx.insert(auditTrailTable).values(
      await signAuditRow(
        auditRow({
          tenantId: key.tenantId,
          actor,
          action: "enrollment_user_key_subject_mismatch",
          resource: "enrollment_user_key",
          resourceId: key.id,
          details: {
            activationId: key.activationId,
            keyUserId: key.userId,
            callerUserId,
            keyThumbprint: key.keyThumbprint,
          },
        }),
      ),
    )
  })
}

async function recordAttestation(key: UserKeyRecord, now: Date): Promise<void> {
  const verifyingMak = key.activation.makThumbprint
  if (!verifyingMak) return
  const t = enrollmentUserKeyTable
  const a = enrollmentActivationTable
  await db()
    .update(t)
    .set({ attestedAt: now, binding: "machine_attested", lastSeenAt: now })
    .where(
      and(
        eq(t.id, key.id),
        eq(t.tenantId, key.tenantId),
        eq(t.status, "active"),
        exists(
          db()
            .select({ id: a.id })
            .from(a)
            .where(
              and(
                eq(a.id, t.activationId),
                eq(a.tenantId, t.tenantId),
                eq(a.status, "active"),
                eq(a.makThumbprint, verifyingMak),
              ),
            ),
        ),
      ),
    )
}

async function touch(key: UserKeyRecord, now: Date): Promise<void> {
  const t = enrollmentUserKeyTable
  await db()
    .update(t)
    .set({ lastSeenAt: now })
    .where(
      and(
        eq(t.id, key.id),
        eq(t.tenantId, key.tenantId),
        eq(t.status, "active"),
        or(isNull(t.lastSeenAt), lt(t.lastSeenAt, new Date(now.getTime() - LAST_SEEN_RESOLUTION_MS))),
      ),
    )
}

export function userKeyProofDeps(input: {
  readonly tenantId: string
  readonly subject: string | null
  readonly subjectSpace?: SubjectSpace
  readonly clientAddress: string
}): UserKeyProofDeps {
  return {
    now: () => new Date(nowMs()),
    findUserKey: findUserKeyRecord,
    reserveNonce: (userKeyId, nonce) =>
      reserveNonce("user-key", `${userKeyId}:${nonce}`, EnrollmentProtocol.NONCE_TTL_SECONDS),
    callerUserId: async () =>
      input.subject
        ? ((await findAgentCallerUser(input.tenantId, input.subject, input.subjectSpace))?.id ?? null)
        : null,
    revokeForSubjectMismatch: (key, callerUserId) => revokeForSubjectMismatch(key, callerUserId, input.clientAddress),
    isBlocked: isUserKeyBlocked,
    recordAttestation,
    touch,
  }
}
