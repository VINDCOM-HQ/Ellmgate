import { nowMs } from "@vindcom/admin-console-core/clock"
import { IdpRefusal } from "@vindcom/platform-core/auth/idp-refusal"
import { assertLocalAuthAllowed } from "./auth-mode"
import { auditAuthEvent } from "./auth"
import { getDownstreamSessionTimeouts, resolveDownstreamTokenLifetimes } from "./downstream-session"
import { getEffectiveLicense } from "./license-enforcement"
import { LocalTokens } from "./local-issuer-tokens"
import { generateOpaqueToken, storeRefreshToken, type RefreshData } from "./oidc-authz"
import { OAUTH_NO_STORE, oauthErrorResponse } from "./oauth-error-response"
import { env } from "#runtime-env"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"
import { resolveCallerPrincipal } from "#lib/server/principal-subject.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export namespace TokenEndpoint {
  export type Grant = {
    readonly sub: string
    readonly tid: string
    readonly groups: readonly string[]
    readonly email?: string
    readonly clientId: string
    readonly scope?: string
    readonly authTime: number
    readonly nonce?: string
    readonly credentialVersion?: number
    readonly family?: string
  }

  export const error = oauthErrorResponse

  export function refused(reason: IdpRefusal.ConsoleReason): Response {
    return Response.json(
      { error: "access_denied", error_description: IdpRefusal.consoleReasonText(reason), reason },
      { status: 400, headers: OAUTH_NO_STORE },
    )
  }

  async function grantGroups(grant: Grant): Promise<string[]> {
    const principal = await resolveCallerPrincipal(grant.tid, grant.sub)
    return ReservedGroups.forSubject({ isOwner: principal.isOwner, externalGroups: grant.groups })
  }

  function includesOpenId(scope: string): boolean {
    return scope.split(" ").includes("openid")
  }

  export async function issue(grant: Grant): Promise<Response> {
    const license = await getEffectiveLicense(grant.tid)
    assertLocalAuthAllowed(license.tier)

    const now = Math.floor(nowMs() / 1000)
    const timeouts = await getDownstreamSessionTimeouts(grant.tid)
    const lifetimes = resolveDownstreamTokenLifetimes({
      timeouts,
      authTimeEpochSeconds: grant.authTime,
      nowEpochSeconds: now,
    })
    if (!lifetimes) {
      await auditAuthEvent("auth_failure", {
        reason: "downstream_session_absolute_timeout",
        tenantId: grant.tid,
        userId: grant.sub,
        subjectSpace: CONSOLE_SUBJECT_SPACE,
      })
      return error("invalid_grant")
    }

    const scope = grant.scope ?? LocalTokens.DEFAULT_SCOPE
    const credentialVersion = grant.credentialVersion ?? 0
    const groups = await grantGroups(grant)
    const subject = {
      issuer: env().ADMIN_CONSOLE_URL,
      subject: grant.sub,
      tenantId: grant.tid,
      groups,
      email: grant.email,
      clientId: grant.clientId,
      authTime: grant.authTime,
      ttlSeconds: lifetimes.idTokenTtlSeconds,
    }
    const access = await LocalTokens.issueAccessToken({ ...subject, scope, credentialVersion })
    const identity = includesOpenId(scope) ? await LocalTokens.issueIdToken({ ...subject, nonce: grant.nonce }) : null

    const refreshToken = generateOpaqueToken()
    const refreshData: RefreshData = {
      sub: grant.sub,
      tid: grant.tid,
      groups,
      email: grant.email,
      clientId: grant.clientId,
      scope,
      authTime: grant.authTime,
      issuedAt: nowMs(),
      credentialVersion,
      ...(grant.family ? { family: grant.family } : {}),
    }
    await storeRefreshToken(refreshToken, refreshData, lifetimes.refreshTtlSeconds)

    return Response.json(
      {
        access_token: access.token,
        token_type: "Bearer",
        expires_in: lifetimes.idTokenTtlSeconds,
        refresh_token: refreshToken,
        scope,
        ...(identity ? { id_token: identity.token } : {}),
      },
      { headers: OAUTH_NO_STORE },
    )
  }
}
