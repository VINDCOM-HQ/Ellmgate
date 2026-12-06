import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { isIntegrationServiceUser } from "#lib/server/integration-service-user.ts"
import { isHiddenServiceAccount } from "#lib/server/service-principal.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { logger } from "#lib/server/server-logger.ts"
import { revokeKeysOfSuspendedUser, suspendAndRevokeUserKeys } from "#lib/server/enrollment/user-key-suspension.ts"
import { ConsoleAccessHolders } from "./console-access-holders"
import { integrationPrincipalManaged, selfActionRefused } from "#lib/server/principal-refusals.ts"

export interface SuspensionChange {
  userId: string
  suspendedAt: Date | null
  suspendedBy: string | null
  previouslySuspendedAt: Date | null
  sessionsRevoked: number
  userKeysRevoked: number
  credentialVersion: number | null
  tokensValidAfter: Date | null
}

type TargetUser = typeof userTable.$inferSelect

async function loadTarget(tenantId: string, userId: string): Promise<TargetUser> {
  const [existing] = await db()
    .select()
    .from(userTable)
    .where(and(eq(userTable.id, userId), eq(userTable.tenantId, tenantId)))
    .limit(1)
  if (!existing || isHiddenServiceAccount(existing)) throw new ApiError(404, "User not found")
  if (isIntegrationServiceUser(existing)) throw integrationPrincipalManaged()
  return existing
}

function isSelf(auth: AuthContext, target: TargetUser, actorId: string | null): boolean {
  return (
    target.id === actorId ||
    target.id === auth.userId ||
    target.idpUserId === auth.userId ||
    target.entraObjectId === auth.userId
  )
}

export function sessionSubjectsFor(target: Pick<TargetUser, "id" | "idpUserId" | "entraObjectId">): string[] {
  return [...new Set([target.id, target.idpUserId, target.entraObjectId].filter((value) => value.length > 0))]
}

async function revokeConsoleSessions(tenantId: string, target: TargetUser): Promise<number> {
  try {
    const counts = await Promise.all(
      sessionSubjectsFor(target).map((subject) => SessionStore.revokeAllForUser(tenantId, subject)),
    )
    return counts.reduce((total, count) => total + count, 0)
  } catch (error) {
    logger.error("Failed to revoke console sessions for a suspended user", {
      error: error,
    })
    throw new ApiError(
      503,
      "The user is suspended, but their console sessions could not be revoked. Suspend the user again to retry.",
    )
  }
}

export async function suspendUser(
  auth: AuthContext,
  userId: string,
  now: Date = new Date(nowMs()),
): Promise<SuspensionChange> {
  const target = await loadTarget(auth.tenantId, userId)
  const actor = await findAgentCallerUser(auth.tenantId, auth.userId, auth.subjectSpace)
  const actorId = actor?.id ?? null
  if (isSelf(auth, target, actorId)) throw selfActionRefused("You cannot suspend your own account.")
  if (target.isOwner) throw new ApiError(403, "The owner account cannot be suspended.")
  await ConsoleAccessHolders.guard(auth.tenantId, ConsoleAccessHolders.withoutUser(target.id))

  const suspendedAt = target.suspendedAt ?? now
  const suspendedBy = target.suspendedAt ? target.suspendedBy : actorId
  const revocation = {
    tenantId: auth.tenantId,
    userId: target.id,
    actor: { actorId: actorId ?? SYSTEM_AUDIT_ACTOR_ID, actorEmail: auth.email || null, ipAddress: null },
    closedBy: actorId,
    now,
  }
  const outcome = target.suspendedAt
    ? await revokeKeysOfSuspendedUser(revocation)
    : await suspendAndRevokeUserKeys({ ...revocation, suspendedAt, suspendedBy })
  const sessionsRevoked = await revokeConsoleSessions(auth.tenantId, target)
  return {
    userId: target.id,
    suspendedAt,
    suspendedBy,
    previouslySuspendedAt: target.suspendedAt,
    sessionsRevoked,
    userKeysRevoked: outcome.userKeysRevoked,
    credentialVersion: outcome.credentials?.credentialVersion ?? null,
    tokensValidAfter: outcome.credentials?.tokensValidAfter ?? null,
  }
}

export async function restoreUser(auth: AuthContext, userId: string): Promise<SuspensionChange> {
  const target = await loadTarget(auth.tenantId, userId)
  if (target.suspendedAt) {
    await db()
      .update(userTable)
      .set({ suspendedAt: null, suspendedBy: null })
      .where(and(eq(userTable.id, target.id), eq(userTable.tenantId, auth.tenantId)))
  }
  return {
    userId: target.id,
    suspendedAt: null,
    suspendedBy: null,
    previouslySuspendedAt: target.suspendedAt,
    sessionsRevoked: 0,
    userKeysRevoked: 0,
    credentialVersion: null,
    tokensValidAfter: null,
  }
}
