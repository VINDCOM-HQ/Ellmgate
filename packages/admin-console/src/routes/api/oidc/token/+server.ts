import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  consumeAuthCode,
  consumeRefreshToken,
  verifyPkceS256,
  type AuthCodeData,
  type RefreshData,
} from "#lib/server/oidc-authz.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { CredentialCheck } from "#lib/server/credential-epoch.ts"
import { CredentialStateStore } from "#lib/server/credential-state-store.ts"
import { auditAuthEvent, type TokenGrantType } from "#lib/server/auth.ts"
import { allowsCommunityGrant, isCommunityClient } from "#lib/server/community-client-policy.ts"
import { TokenEndpoint } from "#lib/server/oidc-token-response.ts"
import { recordInteractiveSignIn } from "#lib/server/interactive-sign-in.ts"
import { TokenExchangeGrant } from "#lib/server/oidc-token-exchange.ts"
import { isValidCodeVerifier } from "@vindcom/platform-core/security/pkce"
import { AuthorizationCodeReplay } from "#lib/server/authorization-code-replay.ts"
import { RefreshTokenReplay } from "#lib/server/refresh-token-replay.ts"
import type { RequestHandler } from "./$types"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const KNOWN_GRANTS: readonly string[] = ["authorization_code", "refresh_token"]

function hasAuthTime<T extends { authTime?: number }>(data: T): data is T & { authTime: number } {
  return Number.isSafeInteger(data.authTime) && (data.authTime ?? -1) >= 0
}

function field(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === "string" ? value : ""
}

async function credentialsCurrent(
  grant: { tid: string; sub: string; credentialVersion?: number },
  reason: string,
  issuedAtSeconds?: number,
): Promise<boolean> {
  const credentials = await CredentialStateStore.read(grant.tid, grant.sub, CONSOLE_SUBJECT_SPACE)
  const verdict = CredentialCheck.consoleCredential(credentials, grant.credentialVersion, "local", issuedAtSeconds)
  if (verdict === "current") return true
  await auditAuthEvent("auth_failure", {
    reason,
    tenantId: grant.tid,
    userId: grant.sub,
    subjectSpace: CONSOLE_SUBJECT_SPACE,
  })
  return false
}

async function auditGrant(grant: TokenEndpoint.Grant, grantType: TokenGrantType): Promise<void> {
  await auditAuthEvent("oidc.token_grant", {
    tenantId: grant.tid,
    userId: grant.sub,
    subjectSpace: CONSOLE_SUBJECT_SPACE,
    clientId: grant.clientId,
    grantType,
  })
}

async function issuedGrant(grant: TokenEndpoint.Grant, grantType: TokenGrantType): Promise<Response> {
  const response = await TokenEndpoint.issue(grant)
  if (response.ok) await auditGrant(grant, grantType)
  return response
}

async function signedIn(grant: TokenEndpoint.Grant): Promise<Response> {
  const issued = await issuedGrant(grant, "authorization_code")
  if (issued.ok) {
    await recordInteractiveSignIn({
      tenantId: grant.tid,
      subject: grant.sub,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
      groups: [...grant.groups],
      guest: null,
      at: new Date(grant.authTime * 1000),
      credentialVersion: grant.credentialVersion,
    })
  }
  return issued
}

async function authorizationCodeGrant(form: FormData, clientId: string): Promise<Response> {
  const code = field(form, "code")
  const codeVerifier = field(form, "code_verifier")
  if (!code || !isValidCodeVerifier(codeVerifier) || form.has("redirect_uri")) {
    return TokenEndpoint.error("invalid_request")
  }

  const data: AuthCodeData | null = await consumeAuthCode(code)
  if (!data) {
    await AuthorizationCodeReplay.respond(code)
    return TokenEndpoint.error("invalid_grant")
  }
  if (data.clientId !== clientId) return TokenEndpoint.error("invalid_grant")
  if (!verifyPkceS256(codeVerifier, data.codeChallenge)) return TokenEndpoint.error("invalid_grant")
  if (!hasAuthTime(data)) return TokenEndpoint.error("invalid_grant")
  if (!(await credentialsCurrent(data, "code_credentials_revoked"))) return TokenEndpoint.error("invalid_grant")
  return signedIn(data)
}

async function refreshTokenGrant(form: FormData, clientId: string): Promise<Response> {
  const refreshToken = field(form, "refresh_token")
  if (!refreshToken) return TokenEndpoint.error("invalid_request")

  const data: RefreshData | null = await consumeRefreshToken(refreshToken)
  if (!data) {
    await RefreshTokenReplay.respond(refreshToken)
    return TokenEndpoint.error("invalid_grant")
  }
  if (data.clientId !== clientId) return TokenEndpoint.error("invalid_grant")
  if (!hasAuthTime(data)) return TokenEndpoint.error("invalid_grant")
  const standing = await LocalAdmin.accountStanding({ tenantId: data.tid, userId: data.sub })
  if (standing === "refused") {
    await auditAuthEvent("auth_failure", {
      reason: "refresh_account_refused",
      tenantId: data.tid,
      userId: data.sub,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
    })
    return TokenEndpoint.refused("account_refused")
  }
  if (standing === "password_change_required") {
    await auditAuthEvent("auth_failure", {
      reason: "refresh_password_change_required",
      tenantId: data.tid,
      userId: data.sub,
      subjectSpace: CONSOLE_SUBJECT_SPACE,
    })
    return TokenEndpoint.refused("password_change_required")
  }
  const issuedAt = data.issuedAt === undefined ? undefined : data.issuedAt / 1000
  if (!(await credentialsCurrent(data, "refresh_credentials_revoked", issuedAt))) {
    return TokenEndpoint.error("invalid_grant")
  }
  return issuedGrant(data, "refresh_token")
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const form = await request.formData().catch(() => null)
    if (!form) return TokenEndpoint.error("invalid_request")

    const grantType = field(form, "grant_type")
    if (grantType === TokenExchangeGrant.GRANT_TYPE) return await TokenExchangeGrant.handle(form)
    if (resolveAuthMode() !== "local") return TokenEndpoint.error("invalid_request", 404)
    const clientId = field(form, "client_id")
    if (!isCommunityClient(clientId)) return TokenEndpoint.error("invalid_client")
    if (!KNOWN_GRANTS.includes(grantType)) return TokenEndpoint.error("unsupported_grant_type")
    if (!allowsCommunityGrant(clientId, grantType)) return TokenEndpoint.error("unauthorized_client")

    if (grantType === "authorization_code") return await authorizationCodeGrant(form, clientId)
    return await refreshTokenGrant(form, clientId)
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) return TokenEndpoint.error("access_denied")
    return TokenEndpoint.error("server_error", 500)
  }
}
