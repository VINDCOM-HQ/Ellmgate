import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { consumePasswordGrantAttempt } from "#lib/server/rate-limiters.ts"
import { isIntegrationServiceUser } from "#lib/server/integration-service-user.ts"
import { isHiddenServiceAccount } from "#lib/server/service-principal.ts"
import { loadTenantRolesForSubject } from "#lib/server/subject-role-resolution.ts"
import { revokeUserCredentials, type UserCredentialRevocationResult } from "#lib/server/user-credential-revocation.ts"
import type { CredentialBump } from "#lib/server/credential-state-store.ts"
import { TemporaryPassword } from "#lib/server/temporary-password.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const CONSOLE_PERMISSION = "console_access"

export type PasswordResetInput = {
  readonly auth: AuthContext
  readonly targetUserId: string
  readonly adminPassword: string | undefined
  readonly clientAddress: string
  readonly now: Date
}

export type PasswordResetOutcome = {
  readonly userId: string
  readonly temporaryPassword: string
  readonly expiresAt: Date
  readonly credentials: CredentialBump
  readonly revoked: UserCredentialRevocationResult
}

type ResetTargetRow = {
  readonly id: string
  readonly email: string
  readonly idpUserId: string
  readonly authSource: string
  readonly isOwner: boolean
  readonly enabled: boolean
  readonly idpGroupsSnapshot: string[] | null
}

async function loadTarget(tenantId: string, userId: string): Promise<ResetTargetRow> {
  const [target] = await db()
    .select({
      id: userTable.id,
      email: userTable.email,
      idpUserId: userTable.idpUserId,
      authSource: userTable.authSource,
      isOwner: userTable.isOwner,
      enabled: userTable.enabled,
      idpGroupsSnapshot: userTable.idpGroupsSnapshot,
    })
    .from(userTable)
    .where(and(eq(userTable.id, userId), eq(userTable.tenantId, tenantId)))
    .limit(1)
  if (!target || isHiddenServiceAccount(target)) throw new ApiError(404, "User not found.")
  return target
}

async function targetIsAdmin(tenantId: string, target: ResetTargetRow): Promise<boolean> {
  const groups = ReservedGroups.forSubject({ isOwner: target.isOwner, externalGroups: target.idpGroupsSnapshot })
  const roles = await loadTenantRolesForSubject({ tenantId, subjectId: target.idpUserId, groups })
  return roles.some((role) => role.permissions[CONSOLE_PERMISSION] === true)
}

function resetActorName(auth: AuthContext): string {
  const displayName = auth.session?.displayName?.trim() ?? ""
  return displayName.length > 0 ? displayName : auth.email
}

async function reauthenticateAdmin(
  auth: AuthContext,
  actorUserUuid: string | null,
  adminPassword: string | undefined,
  clientAddress: string,
): Promise<void> {
  if (!adminPassword) {
    throw new ApiError(400, "Enter your own password to reset another user's password.", "password_required")
  }
  if (!(await consumePasswordGrantAttempt({ ip: clientAddress, username: auth.userId }))) {
    throw new ApiError(429, "Too many re-authentication attempts. Wait a few minutes and try again.", "rate_limited")
  }
  const valid =
    actorUserUuid !== null &&
    (await LocalAdmin.verifyCurrentPassword({ userUuid: actorUserUuid, password: adminPassword }))
  if (!valid) throw new ApiError(403, "Your password is incorrect.", "reauthentication_failed")
}

export async function resetUserPassword(input: PasswordResetInput): Promise<PasswordResetOutcome> {
  const { auth } = input
  const target = await loadTarget(auth.tenantId, input.targetUserId)
  const actor = await LocalAdmin.resolveLocalUser({ tenantId: auth.tenantId, userId: auth.userId })

  const refusal = TemporaryPassword.resetRefusal({
    authMode: resolveAuthMode(),
    hasInteractiveSession: auth.session !== null,
    actorUserUuid: actor?.userUuid ?? null,
    actorIsOwner: actor?.isOwner === true,
    target: {
      id: target.id,
      authSource: target.authSource,
      isOwner: target.isOwner,
      isServiceAccount: isIntegrationServiceUser(target),
      isAdmin: await targetIsAdmin(auth.tenantId, target),
      enabled: target.enabled,
    },
  })
  if (refusal) throw new ApiError(refusal.status, refusal.message, refusal.code)

  await reauthenticateAdmin(auth, actor?.userUuid ?? null, input.adminPassword, input.clientAddress)

  const temporaryPassword = TemporaryPassword.generate()
  const credentials = await LocalAdmin.resetToTemporaryPassword({
    tenantId: auth.tenantId,
    userUuid: target.id,
    temporaryPassword,
    email: target.email,
    now: input.now,
    resetBy: resetActorName(auth),
  })
  const revoked = await revokeUserCredentials({
    tenantId: auth.tenantId,
    userUuid: target.id,
    subjects: [target.id, target.idpUserId],
  })

  return {
    userId: target.id,
    temporaryPassword,
    expiresAt: TemporaryPassword.expiresAt(input.now),
    credentials,
    revoked,
  }
}
