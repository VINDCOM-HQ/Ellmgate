import { loadEnterpriseWebuiOidc } from "@/utils/enterprise-loader"
import type { OidcConfig, TokenSet } from "@vindcom/platform-core/auth/webui-types"

export type { OidcConfig, TokenSet }

const PKCE_VERIFIER_KEY = "ellmgate:oidc:pkce_verifier"
const PKCE_STATE_KEY = "ellmgate:oidc:pkce_state"
const PKCE_RETURN_URL_KEY = "ellmgate:oidc:return_url"

function sanitiseSameOriginReturn(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null
  if (/^[\/\\][\/\\]/.test(raw)) return null
  try {
    const origin = window.location.origin
    const u = new URL(raw, origin)
    if (u.origin !== origin) return null
    return u.pathname + u.search + u.hash
  } catch {
    return null
  }
}

export async function buildAuthUrl(
  config: OidcConfig,
  options?: { returnUrl?: string },
): Promise<{ url: string; codeVerifier: string; state: string }> {
  const oidc = await loadEnterpriseWebuiOidc()
  const result = await oidc.buildAuthUrl(config)

  const safeReturn = sanitiseSameOriginReturn(options?.returnUrl)
  sessionStorage.setItem(PKCE_VERIFIER_KEY, result.codeVerifier)
  sessionStorage.setItem(PKCE_STATE_KEY, result.state)
  if (safeReturn) {
    sessionStorage.setItem(PKCE_RETURN_URL_KEY, safeReturn)
  } else {
    sessionStorage.removeItem(PKCE_RETURN_URL_KEY)
  }

  return result
}

export async function exchangeCode(config: OidcConfig, code: string, codeVerifier: string): Promise<TokenSet> {
  const oidc = await loadEnterpriseWebuiOidc()
  return oidc.exchangeCode(config, code, codeVerifier)
}

export async function refreshTokens(config: OidcConfig, refreshToken: string): Promise<TokenSet> {
  const oidc = await loadEnterpriseWebuiOidc()
  return oidc.refreshTokens(config, refreshToken)
}

export function getStoredPkceParams(): {
  codeVerifier: string | null
  state: string | null
  returnUrl: string | null
} {
  return {
    codeVerifier: sessionStorage.getItem(PKCE_VERIFIER_KEY),
    state: sessionStorage.getItem(PKCE_STATE_KEY),
    returnUrl: sessionStorage.getItem(PKCE_RETURN_URL_KEY),
  }
}

export function clearPkceParams(): void {
  sessionStorage.removeItem(PKCE_VERIFIER_KEY)
  sessionStorage.removeItem(PKCE_STATE_KEY)
  sessionStorage.removeItem(PKCE_RETURN_URL_KEY)
}
