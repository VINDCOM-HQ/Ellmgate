import { ApiError } from "./api-utils"
import { LocalAdmin, type LocalIdentity } from "./local-admin"
import { LocalAuth } from "./local-auth"
import { PasswordScreen } from "./password-screen"
import { revokeUserCredentials, type UserCredentialRevocationResult } from "./user-credential-revocation"
import { consumeChangePasswordAttempt } from "./rate-limiters"
import type { CredentialBump } from "./credential-state-store"
import { validationError } from "@vindcom/platform-core/http/api-error"

export namespace LocalPasswordChange {
  export type Input = {
    readonly identity: LocalIdentity
    readonly newPassword: string
    readonly currentPassword?: string
    readonly clientAddress: string
  }

  export type Result = {
    readonly credentials: CredentialBump
    readonly revoked: UserCredentialRevocationResult
  }

  async function assertAttemptAllowed(input: Input): Promise<void> {
    const allowed = await consumeChangePasswordAttempt({ ip: input.clientAddress, username: input.identity.userId })
    if (!allowed) throw new ApiError(429, "Too many attempts. Wait a few minutes and try again.", "rate_limited")
  }

  async function assertForcedChangeAcceptable(input: Input): Promise<void> {
    const keepsTemporary = await LocalAdmin.verifyCurrentPassword({
      userUuid: input.identity.userUuid,
      password: input.newPassword,
    })
    if (keepsTemporary)
      throw validationError("newPassword", "Choose a new password, not the temporary one you were given.")
  }

  async function assertVoluntaryChangeAcceptable(input: Input): Promise<void> {
    if (!input.currentPassword) throw validationError("currentPassword", "Current password is required.")
    const ok = await LocalAdmin.verifyCurrentPassword({
      userUuid: input.identity.userUuid,
      password: input.currentPassword,
    })
    if (!ok) throw validationError("currentPassword", "Current password is incorrect.")
    if (LocalAuth.normalisePassword(input.currentPassword) === LocalAuth.normalisePassword(input.newPassword)) {
      throw validationError("newPassword", "The new password must be different from the current password.")
    }
  }

  export async function apply(input: Input): Promise<Result> {
    await assertAttemptAllowed(input)
    if (input.identity.mustChangePassword) await assertForcedChangeAcceptable(input)
    else await assertVoluntaryChangeAcceptable(input)
    const rejection = await PasswordScreen.rejectionReason(input.newPassword, { email: input.identity.email })
    if (rejection) throw validationError("newPassword", rejection)

    const credentials = await LocalAdmin.setPassword({
      userUuid: input.identity.userUuid,
      newPassword: input.newPassword,
      email: input.identity.email,
      expectedCredentialVersion: input.identity.credentialVersion,
    })
    const revoked = await revokeUserCredentials({
      tenantId: input.identity.tenantId,
      userUuid: input.identity.userUuid,
      subjects: [input.identity.userUuid, input.identity.userId],
    })
    return { credentials, revoked }
  }
}
