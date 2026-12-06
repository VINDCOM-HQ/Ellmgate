import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { env } from "#runtime-env"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async () => {
  const mode = resolveAuthMode()
  const local = mode === "local"
  const baseUrl = env().ADMIN_CONSOLE_URL

  let oidcProvider: string | null = null
  let oidcClientId: string | null = null
  let oidcDiscoveryUrl: string | null = null
  let oidcScopes: string | null = null

  if (!local) {
    const cfg = IdentityProviderStore.current()
    const agentClientId = cfg?.agentClientIds[0] ?? null
    if (cfg && agentClientId) {
      try {
        const oidc = await loadEnterpriseOidcLogin()
        const info = await oidc.getProviderInfo(IdentityProviderStore.ssoEnv())
        oidcProvider = info.idpType
        oidcClientId = agentClientId
        oidcDiscoveryUrl = info.discoveryUrl
        oidcScopes = info.scopes.join(" ")
      } catch {
        oidcProvider = null
      }
    }
  }

  const signal = AuthMode.Signal.parse({
    mode,
    edition: local ? "community" : "enterprise",
    localLoginEnabled: local,
    issuer: local ? baseUrl : null,
    oidcProvider,
    oidcClientId,
    oidcDiscoveryUrl,
    oidcScopes,
  })

  return Response.json({ data: signal }, { headers: { "Cache-Control": "no-store" } })
}
