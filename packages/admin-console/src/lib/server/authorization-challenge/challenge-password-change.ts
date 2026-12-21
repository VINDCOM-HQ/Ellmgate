import { z } from "zod"
import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { ApiError } from "../api-utils"
import { auditLog } from "../audit"
import { auditAuthEvent } from "../auth"
import { assertCallerNotSuspended } from "../account-suspension"
import { CredentialEpoch } from "../credential-epoch"
import { LocalAdmin, type LocalIdentity } from "../local-admin"
import { LocalPasswordChange } from "../local-password-change"
import { ChallengeCode } from "./challenge-code"
import { ChallengeSession } from "./challenge-session"
import { ChallengeSignIn } from "./challenge-sign-in"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export namespace ChallengePasswordChange {
  export type Outcome =
    | { readonly kind: "code"; readonly code: string }
    | { readonly kind: "invalid_new_password"; readonly authSession: string; readonly message: string }
    | { readonly kind: "invalid_session" }
    | { readonly kind: "rate_limited"; readonly retryAfterSeconds: number }

  export type Input = ChallengeCode.Binding & {
    readonly authSession: string
    readonly newPassword: string
    readonly clientIp: string
    readonly request: Request
  }

  const FALLBACK_MESSAGE = "Choose a different password."
  const RATE_LIMIT_RETRY_SECONDS = 60
  const Issues = z.object({ issues: z.array(z.object({ message: z.string() })).min(1) })

  function messageOf(error: ApiError): string {
    const issues = Issues.safeParse(error.details)
    const message = issues.success ? issues.data.issues[0]?.message : error.message
    return (message ?? FALLBACK_MESSAGE).slice(0, AuthorizationChallenge.MAX_DESCRIPTION_LENGTH)
  }

  async function standing(data: ChallengeSession.Data): Promise<LocalIdentity | null> {
    const identity = await LocalAdmin.resolveLocalUser({ tenantId: data.tenantId, userId: data.userId })
    if (!identity || !identity.mustChangePassword || identity.temporaryPasswordExpired) return null
    if (identity.credentialVersion !== data.credentialVersion) return null
    try {
      await assertCallerNotSuspended(identity.tenantId, identity.userId, "idp")
      return identity
    } catch {
      return null
    }
  }

  async function audited(identity: LocalIdentity, input: Input, result: LocalPasswordChange.Result): Promise<void> {
    await auditLog(
      {
        tenantId: identity.tenantId,
        userId: identity.userUuid,
        subjectSpace: CONSOLE_SUBJECT_SPACE,
        email: identity.email,
        roles: ReservedGroups.forSubject({ isOwner: identity.isOwner, externalGroups: [] }),
        session: null,
      },
      input.request,
      200,
      {
        resource: "user_password",
        resourceId: identity.userUuid,
        action: "password.change",
        details: {
          forcedChange: true,
          currentPasswordVerified: false,
          surface: "app_sign_in",
          ...CredentialEpoch.revocationAuditDetails(result.revoked, result.credentials),
        },
      },
    )
    await auditAuthEvent(ChallengeSignIn.AUDIT_EVENT, {
      tenantId: identity.tenantId,
      userId: identity.userUuid,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      ip: input.clientIp,
      path: AuthorizationChallenge.PATH,
      reason: ChallengeSignIn.AUDIT_SUCCESS,
    })
  }

  async function refusal(
    error: unknown,
    input: Input,
    taken: { readonly data: ChallengeSession.Data; readonly ttlSeconds: number },
  ): Promise<Outcome> {
    if (!(error instanceof ApiError)) throw error
    if (error.status === 429) {
      return { kind: "rate_limited", retryAfterSeconds: error.retryAfterSeconds ?? RATE_LIMIT_RETRY_SECONDS }
    }
    if (error.status !== 400) return { kind: "invalid_session" }
    const kept = await ChallengeSession.retry(input.authSession, taken.data, taken.ttlSeconds)
    return kept
      ? { kind: "invalid_new_password", authSession: input.authSession, message: messageOf(error) }
      : { kind: "invalid_session" }
  }

  export async function change(input: Input): Promise<Outcome> {
    const taken = await ChallengeSession.take(input.authSession)
    if (!taken || taken.data.clientId !== input.clientId) return { kind: "invalid_session" }
    const identity = await standing(taken.data)
    if (!identity) return { kind: "invalid_session" }
    try {
      const result = await LocalPasswordChange.apply({
        identity,
        newPassword: input.newPassword,
        clientAddress: input.clientIp,
      })
      await audited(identity, input, result)
      const code = await ChallengeCode.issue(identity, input, result.credentials.credentialVersion)
      return { kind: "code", code }
    } catch (error) {
      return refusal(error, input, taken)
    }
  }
}
