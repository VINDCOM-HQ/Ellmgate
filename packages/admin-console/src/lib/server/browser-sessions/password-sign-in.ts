import { nowMs } from "@vindcom/admin-console-core/clock"
import type { Cookies } from "@sveltejs/kit"
import { ApiError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { establishBrowserSession } from "#lib/server/session-cookies.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { auditAuthEvent } from "#lib/server/auth.ts"
import { auditLogOwnerBreakGlass } from "#lib/server/audit.ts"
import { assertCallerNotSuspended } from "#lib/server/account-suspension.ts"
import { appSignInAttempt } from "#lib/server/rate-limiters.ts"
import { AccountLockout } from "#lib/server/rate-limiters-lockout.ts"
import { attemptedUsernameHash } from "#lib/server/audit-auth-failure-sampling-username.ts"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
import { signedInResponse, type SignInBody } from "./sign-in-body"
import { requestClientAddress } from "#lib/server/client-address.ts"
import { ConsoleAccess } from "#lib/server/console-access.ts"
import { consoleSignInRefusal } from "./console-access-refusal"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const SESSION_LIFETIME_SECONDS = 8 * 60 * 60

function invalidCredentials(): Response {
  return apiErrorResponse({ status: 401, message: "Invalid credentials" }, { "Cache-Control": "no-store" })
}

function tooManyAttempts(retryAfterSeconds: number): Response {
  return apiErrorResponse(
    { status: 429, message: "Too many sign-in attempts. Try again later.", retryAfterSeconds },
    { "Cache-Control": "no-store" },
  )
}

type SignInAttempt = { readonly username: string; readonly clientIp: string }

async function auditSignInFailure(attempt: SignInAttempt, reason: string): Promise<void> {
  await auditAuthEvent("auth_failure", {
    reason,
    ip: attempt.clientIp,
    usernameHash: await attemptedUsernameHash(attempt.username),
    path: BrowserSessionPaths.COLLECTION,
  })
}

async function refusedBeforeVerification(attempt: SignInAttempt, password: string): Promise<Response | null> {
  if (await AccountLockout.isLocked(attempt.username)) {
    await LocalAuth.matchPassword(null, password)
    await auditSignInFailure(attempt, "account_locked_attempt")
    return invalidCredentials()
  }
  const verdict = await appSignInAttempt({ ip: attempt.clientIp, username: attempt.username })
  if (!verdict.allowed) {
    await auditSignInFailure(attempt, "rate_limited")
    return tooManyAttempts(verdict.retryAfterSeconds)
  }
  return null
}

async function recordInvalidCredentials(attempt: SignInAttempt): Promise<Response> {
  const outcome = await AccountLockout.recordFailure(attempt.username)
  await auditSignInFailure(attempt, "invalid_credentials")
  if (outcome.locked) await auditSignInFailure(attempt, "account_locked")
  return invalidCredentials()
}

type VerifiedIdentity = NonNullable<Awaited<ReturnType<typeof LocalAdmin.verifyLogin>>>

async function expiredTemporaryPassword(identity: VerifiedIdentity, clientIp: string): Promise<Response> {
  await auditAuthEvent("auth_failure", {
    reason: "temporary_password_expired",
    tenantId: identity.tenantId,
    userId: identity.userId,
    subjectSpace: "idp",
    email: identity.email,
    ip: clientIp,
  })
  return apiErrorResponse(
    {
      status: 401,
      code: "temporary_password_expired",
      message: "Your temporary password has expired. Ask your administrator to reset it.",
    },
    { "Cache-Control": "no-store" },
  )
}

function sessionGroups(identity: VerifiedIdentity): string[] {
  return ReservedGroups.forSubject({ isOwner: identity.isOwner, externalGroups: [] })
}

async function openSession(cookies: Cookies, identity: VerifiedIdentity, clientIp: string): Promise<void> {
  await establishBrowserSession({
    cookies,
    tenantId: identity.tenantId,
    userId: identity.userId,
    email: identity.email,
    displayName: identity.displayName,
    groups: sessionGroups(identity),
    directoryId: "local",
    idpType: "local",
    idpToken: null,
    idpTokenExp: Math.floor(nowMs() / 1000) + SESSION_LIFETIME_SECONDS,
    refreshToken: null,
    clientIp,
    credentialVersion: identity.credentialVersion,
    passwordChangeRequired: identity.mustChangePassword,
  })
}

export async function signInWithPassword(input: {
  readonly request: Request
  readonly cookies: Cookies
  readonly body: SignInBody.Password
}): Promise<Response> {
  const clientIp = requestClientAddress(input.request)
  const attempt: SignInAttempt = { username: input.body.email.trim().toLowerCase(), clientIp }
  const refused = await refusedBeforeVerification(attempt, input.body.password)
  if (refused) return refused

  const identity = await LocalAdmin.verifyLogin({ email: input.body.email, password: input.body.password })
  if (!identity) return await recordInvalidCredentials(attempt)
  await AccountLockout.clearFailures(attempt.username)
  if (identity.temporaryPasswordExpired) return await expiredTemporaryPassword(identity, clientIp)
  await assertCallerNotSuspended(identity.tenantId, identity.userId, "idp")

  const oidcConfigured = resolveAuthMode() === "oidc"
  if (oidcConfigured && !identity.isOwner) {
    throw new ApiError(
      403,
      "Local sign-in is restricted to the owner account while an identity provider is configured.",
    )
  }

  const consoleAccess = await ConsoleAccess.allowed({
    tenantId: identity.tenantId,
    userId: identity.userId,
    roles: sessionGroups(identity),
  })
  if (!consoleAccess) {
    return consoleSignInRefusal({
      tenantId: identity.tenantId,
      userId: identity.userUuid,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      clientIp,
      path: BrowserSessionPaths.COLLECTION,
    })
  }

  await openSession(input.cookies, identity, clientIp)
  await auditAuthEvent("login", {
    tenantId: identity.tenantId,
    userId: identity.userId,
    subjectSpace: "idp",
    email: identity.email,
    ip: clientIp,
  })
  if (oidcConfigured) {
    await auditLogOwnerBreakGlass({
      tenantId: identity.tenantId,
      actorId: identity.userUuid,
      email: identity.email,
      ip: clientIp,
    })
  }
  return signedInResponse(identity.mustChangePassword)
}
