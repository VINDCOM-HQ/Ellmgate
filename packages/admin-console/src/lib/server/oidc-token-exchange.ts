import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { TokenExchange } from "@vindcom/enterprise-core/oidc/token-exchange"
import { ClaimExtractors } from "@vindcom/enterprise-core/oidc/claim-extractors"
import { OidcToken } from "@vindcom/enterprise-core/oidc/token-validation"
import { ApiError } from "#lib/server/api-utils.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { IdentityProviderStore, type IdentityProviderConfig } from "#lib/server/identity-provider-store.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { TenantCache } from "#lib/server/tenant-cache.ts"
import { applyProvisioningDepartmentRules, ensureUser } from "#lib/server/auto-provision.ts"
import { assertCallerNotSuspended } from "#lib/server/account-suspension.ts"
import { issueGatewayAccessToken } from "#lib/server/gateway-chat-token.ts"
import { auditAuthEvent, type AuthContext } from "#lib/server/auth.ts"
import { OAUTH_NO_STORE, oauthErrorResponse } from "#lib/server/oauth-error-response.ts"
import { exchangesAtConsole, hostedDomainOf } from "#lib/server/token-exchange-providers.ts"
import { consoleExchangeClientIds } from "#lib/server/token-exchange-clients.ts"
import { idpSubjectSpace } from "#lib/server/subject-space.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export namespace TokenExchangeGrant {
  export const GRANT_TYPE = TokenExchange.GRANT_TYPE
  export const TTL_SECONDS = 900
  const MAX_SUBJECT_TOKEN_LENGTH = 16_384
  const MAX_FIELD_LENGTH = 256

  const Seconds = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

  const SubjectClaims = z.object({
    sub: z.string().min(1).max(320),
    iat: Seconds,
    exp: Seconds,
    auth_time: Seconds.optional(),
    azp: z.string().max(MAX_FIELD_LENGTH).optional(),
    hd: z.string().max(253).optional(),
    email_verified: z.boolean().optional(),
  })
  type SubjectClaims = z.infer<typeof SubjectClaims>

  type Request = { readonly clientId: string; readonly subjectToken: string }

  type Verified = { readonly raw: Record<string, unknown>; readonly claims: SubjectClaims }

  function field(form: FormData, name: string): string {
    const value = form.get(name)
    return typeof value === "string" ? value : ""
  }

  function parseRequest(form: FormData): Request | null {
    const clientId = field(form, "client_id")
    const subjectToken = field(form, "subject_token")
    const requested = field(form, "requested_token_type")
    const valid =
      clientId.length > 0 &&
      clientId.length <= MAX_FIELD_LENGTH &&
      subjectToken.length > 0 &&
      subjectToken.length <= MAX_SUBJECT_TOKEN_LENGTH &&
      field(form, "subject_token_type") === TokenExchange.ID_TOKEN_TYPE &&
      (requested === "" || requested === TokenExchange.ACCESS_TOKEN_TYPE)
    return valid ? { clientId, subjectToken } : null
  }

  async function refuse(reason: string, code = "invalid_grant"): Promise<Response> {
    await auditAuthEvent("auth_failure", { reason: `token_exchange_${reason}` })
    return oauthErrorResponse(code)
  }

  async function verifySubject(cfg: IdentityProviderConfig, request: Request): Promise<Verified | string> {
    const raw = await loadEnterpriseOidcLogin()
      .then((oidc) =>
        oidc.verifyForAudiences({
          env: IdentityProviderStore.ssoEnv(),
          token: request.subjectToken,
          audiences: [request.clientId],
          nowMs: nowMs(),
        }),
      )
      .catch(() => null)
    if (!raw) return "subject_unverified"
    const parsed = SubjectClaims.safeParse(raw)
    if (!parsed.success) return "subject_malformed"
    const claims = parsed.data
    if (claims.azp !== undefined && claims.azp !== request.clientId) return "subject_party_mismatch"
    if (!claims.hd || claims.hd.toLowerCase() !== hostedDomainOf(cfg.domain)) return "hosted_domain_mismatch"
    if (claims.email_verified === false) return "email_unverified"
    if (claims.exp <= Math.floor(nowMs() / 1000)) return "subject_expired"
    return { raw, claims }
  }

  function claimMapping(cfg: IdentityProviderConfig) {
    return ClaimExtractors.mergeWithOverrides("google", {
      userId: cfg.claimUserId ?? undefined,
      email: cfg.claimEmail ?? undefined,
      groups: cfg.claimGroups ?? undefined,
    })
  }

  async function callerContext(
    cfg: IdentityProviderConfig,
    request: Request,
    verified: Verified,
  ): Promise<AuthContext | null> {
    const normalized = OidcToken.extractClaims(verified.raw, claimMapping(cfg), cfg.tenantDirectoryId ?? undefined)
    const groups = ReservedGroups.withoutReserved(normalized.groups)
    const tenantId = normalized.userId ? await TenantCache.resolve(normalized.tenantDirectoryId) : null
    if (!tenantId) return null
    const subjectSpace = idpSubjectSpace(cfg.provider)
    const provisioned = await ensureUser({
      tenantId,
      userId: normalized.userId,
      email: normalized.email,
      displayName: normalized.displayName ?? "",
      idpGroupIds: groups,
      deferDepartmentRules: true,
    })
    await assertCallerNotSuspended(tenantId, normalized.userId, subjectSpace)
    if (provisioned) await applyProvisioningDepartmentRules({ tenantId, idpGroupIds: groups }, provisioned)
    return {
      tenantId,
      userId: normalized.userId,
      subjectSpace,
      email: normalized.email,
      roles: groups,
      clientId: request.clientId,
      session: null,
      bearerIssuedAt: verified.claims.iat,
      ...(verified.claims.auth_time === undefined ? {} : { bearerAuthTime: verified.claims.auth_time }),
    }
  }

  async function issue(auth: AuthContext, request: Request, claims: SubjectClaims): Promise<Response> {
    const now = Math.floor(nowMs() / 1000)
    const ttlSeconds = Math.min(TTL_SECONDS, claims.exp - now)
    const issued = await issueGatewayAccessToken(auth, { clientId: request.clientId, ttlSeconds })
    await auditAuthEvent("oidc.token_grant", {
      tenantId: auth.tenantId,
      userId: auth.userId,
      subjectSpace: auth.subjectSpace,
      clientId: request.clientId,
      grantType: "token_exchange",
    })
    return Response.json(
      {
        access_token: issued.token,
        issued_token_type: TokenExchange.ACCESS_TOKEN_TYPE,
        token_type: "Bearer",
        expires_in: Math.max(0, issued.expiresAt - now),
      },
      { headers: OAUTH_NO_STORE },
    )
  }

  async function exchange(cfg: IdentityProviderConfig, request: Request): Promise<Response> {
    const verified = await verifySubject(cfg, request)
    if (typeof verified === "string") return refuse(verified)
    try {
      const auth = await callerContext(cfg, request, verified)
      if (!auth) return refuse("tenant_unknown", "access_denied")
      return await issue(auth, request, verified.claims)
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      return error.status === 401 ? refuse("credentials_revoked") : refuse("account_refused", "access_denied")
    }
  }

  export async function handle(form: FormData): Promise<Response> {
    const request = parseRequest(form)
    if (!request) return oauthErrorResponse("invalid_request")
    const cfg = resolveAuthMode() === "local" ? null : IdentityProviderStore.current()
    if (!cfg || !exchangesAtConsole(cfg.provider)) return oauthErrorResponse("unsupported_grant_type")
    if (!consoleExchangeClientIds(cfg).includes(request.clientId)) return oauthErrorResponse("invalid_client", 401)
    return exchange(cfg, request)
  }
}
