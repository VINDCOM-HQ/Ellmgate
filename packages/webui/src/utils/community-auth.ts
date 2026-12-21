import { WebuiSettings } from "@/config/runtime-settings"
import { z } from "zod"
import type { TokenSet } from "@/utils/oidc"
import { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { AppSignIn } from "@vindcom/platform-core/auth/app-sign-in"
import { CommunityToken } from "@vindcom/platform-core/auth/community-token"
import { gatewayIdentityHeaders } from "@/utils/client-type"

export const COMMUNITY_CLIENT_ID = "ellmgate-webui"

export const COMMUNITY_SCOPE = CommunityToken.SCOPES.join(" ")

const SignInSettingsReply = z.strictObject({ data: AuthMode.Signal })

export type CommunityOptions = { readonly fetchFn?: typeof fetch }

export function isCommunityMode(signal: AuthMode.Signal): boolean {
  return signal.mode === "local" && signal.localLoginEnabled
}

export function allowsLoopbackHttp(): boolean {
  return WebuiSettings.allowsLoopbackHttp()
}

export async function fetchAuthMode(adminConsoleUrl: string): Promise<AuthMode.Signal | null> {
  const base = adminConsoleUrl.replace(/\/$/, "")
  if (!AuthMode.isSecureUrl(base, allowsLoopbackHttp())) return null
  try {
    const response = await fetch(`${base}/api/v1/sign-in-settings`, {
      method: "GET",
      headers: { Accept: "application/json", ...gatewayIdentityHeaders() },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return null
    return SignInSettingsReply.parse(await response.json()).data
  } catch {
    return null
  }
}

export async function communityEndpoints(
  signal: AuthMode.Signal,
  options: CommunityOptions = {},
): Promise<AppSignIn.Endpoints> {
  const issuer = signal.issuer?.replace(/\/+$/, "")
  if (!issuer || !isCommunityMode(signal)) throw new AppSignIn.Refused(AppSignIn.MESSAGES.notAvailable)
  return AppSignIn.discover(issuer, { allowLoopbackHttp: allowsLoopbackHttp(), fetchFn: options.fetchFn })
}

export async function refreshCommunityTokens(signal: AuthMode.Signal, refreshToken: string): Promise<TokenSet> {
  const { tokenEndpoint } = await communityEndpoints(signal)
  return CommunityToken.refreshTokens(tokenEndpoint, COMMUNITY_CLIENT_ID, refreshToken)
}
