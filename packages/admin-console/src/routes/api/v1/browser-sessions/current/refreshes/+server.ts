import { nowMs } from "@vindcom/admin-console-core/clock"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { ssoEnvConfigured } from "#lib/server/auth-mode.ts"
import { auditAuthEvent } from "#lib/server/auth.ts"
import { isAllowedAuthMutationOrigin } from "#lib/server/auth-mutation-origin.ts"
import { sessionCookieName, clearAuthCookies } from "#lib/server/session-cookies.ts"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import type { RequestHandler } from "./$types"
import { apiErrorResponse } from "#lib/server/api-utils.ts"
import { idpSubjectSpace } from "#lib/server/subject-space.ts"

export const POST: RequestHandler = async ({ cookies, request }) => {
  if (!isAllowedAuthMutationOrigin(request)) {
    return apiErrorResponse({ status: 403, message: "Forbidden" })
  }

  const sessionId = cookies.get(sessionCookieName())
  if (!sessionId) {
    return apiErrorResponse({ status: 401, message: "No session" })
  }

  const session = await SessionStore.get(sessionId)
  if (!session) {
    clearAuthCookies(cookies)
    return apiErrorResponse({ status: 401, message: "Session expired" })
  }

  if (!session.refreshToken || !ssoEnvConfigured()) {
    return apiErrorResponse({ status: 401, message: "No refresh token available" })
  }

  let result
  try {
    const oidc = await loadEnterpriseOidcLogin()
    result = await oidc.refreshTokens({
      env: IdentityProviderStore.ssoEnv(),
      refreshToken: session.refreshToken,
      idToken: session.idpToken,
      nowMs: nowMs(),
    })
  } catch {
    return apiErrorResponse({ status: 502, message: "Token refresh request failed" })
  }

  if (result.rejected) {
    await SessionStore.destroy(sessionId)
    clearAuthCookies(cookies)
    return apiErrorResponse({ status: 401, message: "Refresh token expired" })
  }

  await SessionStore.updateTokens(sessionId, result.idpToken, result.idpTokenExp, result.refreshToken)

  try {
    await auditAuthEvent("refresh", {
      tenantId: session.tenantId,
      userId: session.userId,
      subjectSpace: idpSubjectSpace(session.idpType),
      email: session.email,
    })
  } catch {}

  return Response.json({ data: { expiresAt: HouseTimestamp.of(result.idpTokenExp * 1000) } })
}
