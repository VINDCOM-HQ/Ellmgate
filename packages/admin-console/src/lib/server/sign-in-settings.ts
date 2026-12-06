import { COMMUNITY_TOKEN_AUDIENCE } from "@vindcom/platform-core/auth/community-clients"
import { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"
import { env } from "#runtime-env"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { loadEnterpriseOidcLogin } from "#lib/server/enterprise-loader.ts"
import { LocalTokens } from "#lib/server/local-issuer-tokens.ts"
import { exchangesAtConsole } from "#lib/server/token-exchange-providers.ts"

const LOCAL_CLIENT_IDS = { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" } as const

function consoleUrl(): string {
  return env().ADMIN_CONSOLE_URL.replace(/\/+$/, "")
}

function issuerOf(discoveryUrl: string): string | null {
  return discoveryUrl.endsWith(AuthMode.OPENID_CONFIGURATION)
    ? discoveryUrl.slice(0, -AuthMode.OPENID_CONFIGURATION.length)
    : null
}

export function tokenExchangeEndpoint(): string {
  return `${consoleUrl()}/api/oidc/token`
}

function localSettings(): SignInSettings.Document {
  return {
    consoleUrl: consoleUrl(),
    edition: "community",
    provider: "local",
    issuer: consoleUrl(),
    clientIds: { ...LOCAL_CLIENT_IDS },
    scopes: [...LocalTokens.SCOPES],
    apiAudience: COMMUNITY_TOKEN_AUDIENCE,
    tokenExchange: null,
  }
}

async function enterpriseSettings(): Promise<SignInSettings.Document | null> {
  const cfg = IdentityProviderStore.current()
  const agentClientId = cfg?.agentClientIds[0]
  if (!cfg || !agentClientId) return null
  const info = await loadEnterpriseOidcLogin()
    .then((oidc) => oidc.getProviderInfo(IdentityProviderStore.ssoEnv()))
    .catch(() => null)
  const issuer = info ? issuerOf(info.discoveryUrl) : null
  const provider = SignInSettings.Provider.safeParse(info?.idpType)
  if (!info || !issuer || !provider.success) return null
  const exchanges = exchangesAtConsole(provider.data)
  return {
    consoleUrl: consoleUrl(),
    edition: "enterprise",
    provider: provider.data,
    issuer,
    clientIds: { desktop: agentClientId, tui: agentClientId, vscode: agentClientId },
    scopes: [...info.scopes],
    apiAudience: exchanges ? COMMUNITY_TOKEN_AUDIENCE : (cfg.additionalAudiences[0] ?? agentClientId),
    tokenExchange: exchanges
      ? { tokenEndpoint: tokenExchangeEndpoint(), subjectTokenType: SignInSettings.ID_TOKEN_TYPE }
      : null,
  }
}

export async function currentSignInSettings(): Promise<SignInSettings.Document | null> {
  const settings = resolveAuthMode() === "local" ? localSettings() : await enterpriseSettings()
  return settings && SignInSettings.parse(settings, { allowLoopbackHttp: true }) ? settings : null
}
