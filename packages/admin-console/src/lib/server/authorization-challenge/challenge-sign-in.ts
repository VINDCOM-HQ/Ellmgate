import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { LocalAdmin, type LocalIdentity } from "../local-admin"
import { LocalAuth } from "../local-auth"
import { auditAuthEvent } from "../auth"
import { assertCallerNotSuspended } from "../account-suspension"
import { appSignInAttempt } from "../rate-limiters"
import { AccountLockout } from "../rate-limiters-lockout"
import { attemptedUsernameHash } from "../audit-auth-failure-sampling-username"
import { ChallengeCode } from "./challenge-code"
import { ChallengeSession } from "./challenge-session"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

export namespace ChallengeSignIn {
  export const AUDIT_EVENT = "local.app_sign_in"
  export const AUDIT_SUCCESS = "success"

  export type Outcome =
    | { readonly kind: "code"; readonly code: string }
    | { readonly kind: "password_change_required"; readonly authSession: string }
    | { readonly kind: "invalid_credentials" }
    | { readonly kind: "temporary_password_expired" }
    | { readonly kind: "rate_limited"; readonly retryAfterSeconds: number }

  export type Input = ChallengeCode.Binding & {
    readonly username: string
    readonly password: string
    readonly clientIp: string
  }

  type Attempt = { readonly username: string; readonly clientIp: string; readonly clientId: string }

  async function auditFailure(attempt: Attempt, reason: string): Promise<void> {
    await auditAuthEvent(AUDIT_EVENT, {
      reason,
      ip: attempt.clientIp,
      usernameHash: await attemptedUsernameHash(attempt.username),
      path: AuthorizationChallenge.PATH,
    })
  }

  async function auditIdentity(identity: LocalIdentity, attempt: Attempt, reason: string | null): Promise<void> {
    await auditAuthEvent(AUDIT_EVENT, {
      tenantId: identity.tenantId,
      userId: identity.userUuid,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      ip: attempt.clientIp,
      path: AuthorizationChallenge.PATH,
      reason: reason ?? AUDIT_SUCCESS,
    })
  }

  async function refusedBeforeVerification(attempt: Attempt, password: string): Promise<Outcome | null> {
    if (await AccountLockout.isLocked(attempt.username)) {
      await LocalAuth.matchPassword(null, password)
      await auditFailure(attempt, "account_locked_attempt")
      return { kind: "invalid_credentials" }
    }
    const verdict = await appSignInAttempt({ ip: attempt.clientIp, username: attempt.username })
    if (!verdict.allowed) {
      await auditFailure(attempt, "rate_limited")
      return { kind: "rate_limited", retryAfterSeconds: verdict.retryAfterSeconds }
    }
    return null
  }

  async function suspended(identity: LocalIdentity): Promise<boolean> {
    try {
      await assertCallerNotSuspended(identity.tenantId, identity.userId, "idp")
      return false
    } catch {
      return true
    }
  }

  async function failed(attempt: Attempt, identity: LocalIdentity | null): Promise<null> {
    const outcome = await AccountLockout.recordFailure(attempt.username)
    if (identity) await auditIdentity(identity, attempt, "account_suspended")
    else await auditFailure(attempt, "invalid_credentials")
    if (outcome.locked) await auditFailure(attempt, "account_locked")
    return null
  }

  async function verified(attempt: Attempt, password: string): Promise<LocalIdentity | null> {
    const identity = await LocalAdmin.verifyLogin({ email: attempt.username, password })
    if (!identity) return failed(attempt, null)
    if (await suspended(identity)) return failed(attempt, identity)
    await AccountLockout.clearFailures(attempt.username)
    return identity
  }

  export async function signIn(input: Input): Promise<Outcome> {
    const attempt: Attempt = {
      username: input.username.toLowerCase(),
      clientIp: input.clientIp,
      clientId: input.clientId,
    }
    const refused = await refusedBeforeVerification(attempt, input.password)
    if (refused) return refused
    const identity = await verified(attempt, input.password)
    if (!identity) return { kind: "invalid_credentials" }
    if (identity.temporaryPasswordExpired) {
      await auditIdentity(identity, attempt, "temporary_password_expired")
      return { kind: "temporary_password_expired" }
    }
    if (identity.mustChangePassword) {
      const authSession = await ChallengeSession.start({
        clientId: input.clientId,
        tenantId: identity.tenantId,
        userId: identity.userId,
        credentialVersion: identity.credentialVersion,
      })
      await auditIdentity(identity, attempt, "password_change_required")
      return { kind: "password_change_required", authSession }
    }
    const code = await ChallengeCode.issue(identity, input, identity.credentialVersion)
    await auditIdentity(identity, attempt, null)
    return { kind: "code", code }
  }
}
