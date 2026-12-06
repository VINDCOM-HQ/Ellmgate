import { nowMs } from "@vindcom/admin-console-core/clock"
import { db } from "#db"
import { userTable, roleTable } from "#schema"
import { eq, and, or } from "drizzle-orm"
import { ensureTenant } from "./auto-provision"
import { LocalAuth } from "./local-auth"
import { ApiError } from "./api-utils"
import { isUuidString } from "./idp-directory"
import { CredentialStateStore, type CredentialBump } from "./credential-state-store"
import { TemporaryPassword } from "./temporary-password"
import { PciMode } from "./local-auth-pci"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { GLOBAL_ADMINISTRATOR } from "#lib/built-in-roles.ts"

const LOCAL_TENANT_DIRECTORY = "local"
const LOCAL_IDP_TYPE = "local"
const PASSWORD_RESET_BY_MAX_LENGTH = 320

export type PasswordResetNotice = {
  readonly resetAt: Date
  readonly resetBy: string | null
}

export interface LocalIdentity {
  tenantId: string
  userId: string
  userUuid: string
  email: string
  displayName: string
  isOwner: boolean
  mustChangePassword: boolean
  credentialVersion: number
  temporaryPasswordExpired?: boolean
}

function normaliseEmail(raw: string): string {
  const email = raw.trim().toLowerCase()
  if (!email || !email.includes("@")) throw validationError("email", "A valid email address is required.")
  return email
}

async function bindAdminRoleToOwnerGroup(tenantId: string): Promise<void> {
  await db()
    .update(roleTable)
    .set({ idpGroupIds: [LocalAuth.LOCAL_ADMIN_GROUP], entraGroupIds: [LocalAuth.LOCAL_ADMIN_GROUP] })
    .where(
      and(eq(roleTable.tenantId, tenantId), eq(roleTable.name, GLOBAL_ADMINISTRATOR), eq(roleTable.isSystem, true)),
    )
}

export namespace LocalAdmin {
  export async function exists(): Promise<boolean> {
    const [row] = await db()
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.authSource, "local"))
      .limit(1)
    return !!row
  }

  export async function createOwner(input: { email: string; password: string }): Promise<LocalIdentity> {
    const policyError = await LocalAuth.passwordPolicyError(input.password, { email: input.email })
    if (policyError) throw validationError("password", policyError)

    const email = normaliseEmail(input.email)

    if (await exists()) throw new ApiError(403, "An administrator account already exists.")

    const tenantId = await ensureTenant(LOCAL_TENANT_DIRECTORY, LOCAL_IDP_TYPE, [LocalAuth.LOCAL_ADMIN_GROUP])
    const { passwordHash } = await LocalAuth.hashPassword(input.password)
    const displayName = email.split("@")[0] || "Administrator"
    const userId = `local:${email}`

    const [user] = await db()
      .insert(userTable)
      .values({
        tenantId,
        entraObjectId: userId,
        idpUserId: userId,
        email,
        displayName,
        authSource: "local",
        isOwner: true,
        mustChangePassword: false,
        passwordHash,
        enabled: true,
        lastLoginAt: new Date(),
      })
      .onConflictDoNothing()
      .returning({ id: userTable.id })

    if (!user) throw new ApiError(409, "An administrator account already exists.")

    await bindAdminRoleToOwnerGroup(tenantId)

    return {
      tenantId,
      userId,
      userUuid: user.id,
      email,
      displayName,
      isOwner: true,
      mustChangePassword: false,
      credentialVersion: 0,
    }
  }

  export async function createUser(input: {
    email: string
    password: string
    tenantId: string
  }): Promise<LocalIdentity> {
    const policyError = await LocalAuth.passwordPolicyError(input.password, {
      email: input.email,
      pciMode: await PciMode.forTenant(input.tenantId),
    })
    if (policyError) throw validationError("password", policyError)

    const email = normaliseEmail(input.email)
    const { passwordHash } = await LocalAuth.hashPassword(input.password)
    const displayName = email.split("@")[0] || "User"
    const userId = `local:${email}`

    const [user] = await db()
      .insert(userTable)
      .values({
        tenantId: input.tenantId,
        entraObjectId: userId,
        idpUserId: userId,
        email,
        displayName,
        authSource: "local",
        isOwner: false,
        mustChangePassword: true,
        temporaryPasswordExpiresAt: TemporaryPassword.expiresAt(new Date(nowMs())),
        passwordHash,
        enabled: true,
      })
      .onConflictDoNothing()
      .returning({ id: userTable.id })

    if (!user) throw new ApiError(409, "A user with that email already exists.")

    return {
      tenantId: input.tenantId,
      userId,
      userUuid: user.id,
      email,
      displayName,
      isOwner: false,
      mustChangePassword: true,
      credentialVersion: 0,
    }
  }

  export async function setPassword(input: {
    userUuid: string
    newPassword: string
    email?: string
    expectedCredentialVersion: number
  }): Promise<CredentialBump> {
    const policyError = await LocalAuth.passwordPolicyError(input.newPassword, {
      email: input.email,
      pciMode: await PciMode.forUser(input.userUuid),
    })
    if (policyError) throw validationError("newPassword", policyError)

    const { passwordHash } = await LocalAuth.hashPassword(input.newPassword)

    const [updated] = await db()
      .update(userTable)
      .set({
        passwordHash,
        mustChangePassword: false,
        temporaryPasswordExpiresAt: null,
        passwordResetAt: null,
        passwordResetBy: null,
        ...CredentialStateStore.bump(),
      })
      .where(
        and(
          eq(userTable.id, input.userUuid),
          eq(userTable.authSource, "local"),
          eq(userTable.credentialVersion, input.expectedCredentialVersion),
        ),
      )
      .returning(CredentialStateStore.bumped)

    if (!updated)
      throw new ApiError(409, "Your password was changed in another session. Sign in again.", "credential_conflict")
    return updated
  }

  export async function verifyLogin(input: { email: string; password: string }): Promise<LocalIdentity | null> {
    return verifyLoginConstantTime(input)
  }

  export async function verifyLoginConstantTime(input: {
    email: string
    password: string
  }): Promise<LocalIdentity | null> {
    const email = input.email.trim().toLowerCase()
    const [user] = await db()
      .select({
        id: userTable.id,
        tenantId: userTable.tenantId,
        idpUserId: userTable.idpUserId,
        email: userTable.email,
        displayName: userTable.displayName,
        passwordHash: userTable.passwordHash,
        enabled: userTable.enabled,
        isOwner: userTable.isOwner,
        mustChangePassword: userTable.mustChangePassword,
        temporaryPasswordExpiresAt: userTable.temporaryPasswordExpiresAt,
        credentialVersion: userTable.credentialVersion,
      })
      .from(userTable)
      .where(and(eq(userTable.email, email), eq(userTable.authSource, "local")))
      .limit(1)

    const stored = user && user.enabled && user.passwordHash ? { passwordHash: user.passwordHash } : null
    const matched = await LocalAuth.matchPassword(stored, input.password)
    if (!user || !matched) return null

    return {
      tenantId: user.tenantId,
      userId: user.idpUserId,
      userUuid: user.id,
      email: user.email,
      displayName: user.displayName,
      isOwner: user.isOwner,
      mustChangePassword: user.mustChangePassword,
      credentialVersion: user.credentialVersion,
      temporaryPasswordExpired: TemporaryPassword.isExpired(
        { mustChangePassword: user.mustChangePassword, expiresAt: user.temporaryPasswordExpiresAt },
        new Date(nowMs()),
      ),
    }
  }

  export async function resetToTemporaryPassword(input: {
    tenantId: string
    userUuid: string
    temporaryPassword: string
    email: string
    now: Date
    resetBy: string
  }): Promise<CredentialBump> {
    const policyError = await LocalAuth.passwordPolicyError(input.temporaryPassword, {
      email: input.email,
      pciMode: await PciMode.forTenant(input.tenantId),
    })
    if (policyError) throw validationError("temporaryPassword", policyError)

    const { passwordHash } = await LocalAuth.hashPassword(input.temporaryPassword)
    const [updated] = await db()
      .update(userTable)
      .set({
        passwordHash,
        mustChangePassword: true,
        temporaryPasswordExpiresAt: TemporaryPassword.expiresAt(input.now),
        passwordResetAt: input.now,
        passwordResetBy: input.resetBy.slice(0, PASSWORD_RESET_BY_MAX_LENGTH),
        ...CredentialStateStore.bump(),
      })
      .where(
        and(
          eq(userTable.id, input.userUuid),
          eq(userTable.tenantId, input.tenantId),
          eq(userTable.authSource, "local"),
          eq(userTable.isOwner, false),
        ),
      )
      .returning(CredentialStateStore.bumped)

    if (!updated) throw new ApiError(404, "User not found.")
    return updated
  }

  export async function passwordResetNotice(input: {
    readonly tenantId: string
    readonly userId: string
  }): Promise<PasswordResetNotice | null> {
    const [user] = await db()
      .select({ resetAt: userTable.passwordResetAt, resetBy: userTable.passwordResetBy })
      .from(userTable)
      .where(
        and(
          eq(userTable.tenantId, input.tenantId),
          eq(userTable.idpUserId, input.userId),
          eq(userTable.authSource, "local"),
        ),
      )
      .limit(1)
    return user?.resetAt ? { resetAt: user.resetAt, resetBy: user.resetBy } : null
  }

  export async function accountStanding(input: {
    readonly tenantId: string
    readonly userId: string
  }): Promise<"active" | "refused" | "password_change_required"> {
    const [user] = await db()
      .select({
        enabled: userTable.enabled,
        suspendedAt: userTable.suspendedAt,
        mustChangePassword: userTable.mustChangePassword,
      })
      .from(userTable)
      .where(
        and(
          eq(userTable.tenantId, input.tenantId),
          isUuidString(input.userId)
            ? and(eq(userTable.id, input.userId), eq(userTable.authSource, "local"))
            : eq(userTable.idpUserId, input.userId),
        ),
      )
      .limit(1)
    if (!user || !user.enabled || user.suspendedAt !== null) return "refused"
    return user.mustChangePassword ? "password_change_required" : "active"
  }

  export async function resolveLocalUser(input: { tenantId: string; userId: string }): Promise<LocalIdentity | null> {
    const [user] = await db()
      .select({
        id: userTable.id,
        tenantId: userTable.tenantId,
        idpUserId: userTable.idpUserId,
        email: userTable.email,
        displayName: userTable.displayName,
        passwordHash: userTable.passwordHash,
        enabled: userTable.enabled,
        isOwner: userTable.isOwner,
        mustChangePassword: userTable.mustChangePassword,
        temporaryPasswordExpiresAt: userTable.temporaryPasswordExpiresAt,
        credentialVersion: userTable.credentialVersion,
      })
      .from(userTable)
      .where(
        and(
          eq(userTable.tenantId, input.tenantId),
          isUuidString(input.userId)
            ? or(eq(userTable.id, input.userId), eq(userTable.idpUserId, input.userId))
            : eq(userTable.idpUserId, input.userId),
          eq(userTable.authSource, "local"),
        ),
      )
      .limit(1)

    if (!user || !user.enabled) return null
    return {
      tenantId: user.tenantId,
      userId: user.idpUserId,
      userUuid: user.id,
      email: user.email,
      displayName: user.displayName,
      isOwner: user.isOwner,
      mustChangePassword: user.mustChangePassword,
      credentialVersion: user.credentialVersion,
      temporaryPasswordExpired: TemporaryPassword.isExpired(
        { mustChangePassword: user.mustChangePassword, expiresAt: user.temporaryPasswordExpiresAt },
        new Date(nowMs()),
      ),
    }
  }

  export async function verifyCurrentPassword(input: { userUuid: string; password: string }): Promise<boolean> {
    const [user] = await db()
      .select({ passwordHash: userTable.passwordHash })
      .from(userTable)
      .where(and(eq(userTable.id, input.userUuid), eq(userTable.authSource, "local")))
      .limit(1)
    const stored = user?.passwordHash ? { passwordHash: user.passwordHash } : null
    return LocalAuth.matchPassword(stored, input.password)
  }
}
