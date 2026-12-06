import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { oauthErrorResponse } from "#lib/server/oauth-error-response.ts"
import { WebuiTokenProxy } from "#lib/server/webui-token-proxy.ts"
import type { RequestHandler } from "./$types"

type OidcLogin = Awaited<ReturnType<typeof loadEnterpriseOidcLogin>>

async function enterpriseLogin(): Promise<OidcLogin | null> {
  try {
    return await loadEnterpriseOidcLogin()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}

function exchange(oidc: OidcLogin, env: Record<string, string | undefined>, grant: WebuiTokenProxy.Grant) {
  return grant.grant_type === "authorization_code"
    ? oidc.exchangeSpaCode({
        env,
        code: grant.code,
        codeVerifier: grant.code_verifier,
        redirectUri: grant.redirect_uri,
      })
    : oidc.refreshSpaTokens({ env, refreshToken: grant.refresh_token })
}

const WEBUI_UNCONFIGURED_RETRY_SECONDS = 300

export const POST: RequestHandler = async ({ request }) => {
  if (!WebuiTokenProxy.originAllowed(request)) return oauthErrorResponse("invalid_client")
  const parsed = await WebuiTokenProxy.parse(request)
  if ("error" in parsed) return oauthErrorResponse(parsed.error)
  const webuiEnv = IdentityProviderStore.webuiSsoEnv()
  if (!webuiEnv)
    return oauthErrorResponse("temporarily_unavailable", 503, { retryAfterSeconds: WEBUI_UNCONFIGURED_RETRY_SECONDS })
  const oidc = await enterpriseLogin().catch(() => undefined)
  if (oidc === undefined) return oauthErrorResponse("server_error", 500)
  if (oidc === null) return oauthErrorResponse("invalid_request", 404)
  try {
    return WebuiTokenProxy.issued(await exchange(oidc, webuiEnv, parsed.grant))
  } catch (error) {
    return error instanceof oidc.OidcLoginError && error.status < 500
      ? oauthErrorResponse("invalid_grant")
      : oauthErrorResponse("server_error", 502)
  }
}
