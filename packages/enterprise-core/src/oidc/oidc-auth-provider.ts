import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import { OidcDiscovery } from "./discovery"
import type { DiscoveryDocument } from "./types"
import {
  generateCodeChallenge as generatePkceCodeChallenge,
  generateCodeVerifier as generatePkceCodeVerifier,
} from "@vindcom/platform-core/security/pkce"
import z from "zod"
import { SignInFreshness } from "./sign-in-freshness"
import { IdTokenClaims } from "./id-token-claims"
import { DeviceAuthorization } from "./device-authorization"
import { OidcTokenEndpoint } from "./token-endpoint"
import { TokenExchange } from "./token-exchange"

export namespace OidcAuthProvider {
  export const Config = z.object({
    discoveryUrl: z.string().url(),
    clientId: z.string(),
    redirectUri: z.string().url().default("https://127.0.0.1:19284/auth/callback"),
    scopes: z.array(z.string()).default(["openid", "profile", "email", "offline_access"]),
    adminConsoleUrl: z.string().url(),
    tenantId: z.string().optional(),
    idpType: z.string().optional(),
    freshSignIn: z.boolean().optional(),
    tokenExchangeEndpoint: z.string().url().optional(),
  })
  export type Config = z.infer<typeof Config>

  export const TokenSet = z.object({
    accessToken: z.string(),
    refreshToken: z.string(),
    idToken: z.string().optional(),
    expiresAt: z.number(),
    scope: z.string().optional(),
  })
  export type TokenSet = z.infer<typeof TokenSet>

  export function requireRedirectTransport(uri: string): void {
    if (uri === "tauri://localhost/auth/callback") return
    requireHttpTransport(uri)
  }

  function getDiscovery(discoveryUrl: string): Promise<DiscoveryDocument> {
    return OidcDiscovery.fetch(discoveryUrl)
  }

  export function clearCache(): void {
    OidcDiscovery.clearCache()
  }

  function randomUrlSafeToken(): string {
    const array = new Uint8Array(32)
    crypto.getRandomValues(array)
    return base64UrlEncode(array)
  }

  export function generateCodeVerifier(): string {
    return generatePkceCodeVerifier()
  }

  export async function generateCodeChallenge(verifier: string): Promise<string> {
    return generatePkceCodeChallenge(verifier)
  }

  export function generateNonce(): string {
    return randomUrlSafeToken()
  }

  export function idTokenNonceMatches(idToken: string, expectedNonce: string): boolean {
    try {
      const parts = idToken.split(".")
      if (parts.length !== 3) return false
      const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString()) as { nonce?: unknown }
      return typeof payload.nonce === "string" && payload.nonce === expectedNonce
    } catch {
      return false
    }
  }

  export async function buildAuthUrl(
    config: Config,
    codeVerifier: string,
    state: string,
    nonce?: string,
  ): Promise<string> {
    requireRedirectTransport(config.redirectUri)
    const discovery = await getDiscovery(config.discoveryUrl)
    const codeChallenge = await generateCodeChallenge(codeVerifier)
    const params = new URLSearchParams({
      client_id: config.clientId,
      response_type: "code",
      redirect_uri: config.redirectUri,
      scope: config.scopes.join(" "),
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      response_mode: "query",
    })
    if (nonce) params.set("nonce", nonce)
    for (const [name, value] of Object.entries(SignInFreshness.params(config.freshSignIn === true, discovery))) {
      params.set(name, value)
    }

    return `${discovery.authorization_endpoint}?${params.toString()}`
  }

  export type SignInCheck = { readonly nonce?: string; readonly startedAtSecs: number }

  export async function verifySignIn(config: Config, tokens: TokenSet, check: SignInCheck): Promise<void> {
    if (check.nonce !== undefined && !IdTokenClaims.nonceMatches(tokens.idToken, check.nonce)) {
      throw new IdTokenClaims.Refused("mismatched")
    }
    const discovery = await getDiscovery(config.discoveryUrl)
    IdTokenClaims.assertValid(tokens.idToken, {
      issuer: discovery.issuer,
      clientId: config.clientId,
      tenant: config.tenantId,
      nowSecs: Math.floor(Date.now() / 1000),
      authenticatedAfterSecs: config.freshSignIn === true ? check.startedAtSecs : undefined,
    })
  }

  export type DevicePrompt = {
    readonly userCode: string
    readonly verificationUri: string
    readonly verificationUriComplete: string | null
    readonly idpHost: string
    readonly expiresAtMs: number
    readonly reason: string
  }

  export type DeviceLoginOptions = {
    readonly reason: string
    readonly onPrompt: (prompt: DevicePrompt) => void
    readonly signal?: AbortSignal
    readonly pacer?: DeviceAuthorization.Pacer
    readonly allowLoopbackHttp?: boolean
  }

  export async function deviceLogin(config: Config, options: DeviceLoginOptions): Promise<TokenSet> {
    const allowLoopbackHttp = options.allowLoopbackHttp === true
    const pacer = options.pacer ?? DeviceAuthorization.systemPacer
    const discovery = await getDiscovery(config.discoveryUrl)
    const endpoint = discovery.device_authorization_endpoint
    if (!endpoint || !DeviceAuthorization.secureUrl(endpoint, allowLoopbackHttp)) {
      throw new DeviceAuthorization.Failed(DeviceAuthorization.MESSAGES.unsupported)
    }
    const startedMs = pacer.nowMs()
    const authorization = await DeviceAuthorization.request(
      endpoint,
      config.clientId,
      config.scopes,
      allowLoopbackHttp,
      options.signal,
    )
    const expiresAtMs = startedMs + authorization.expiresIn * 1000
    options.onPrompt({
      userCode: authorization.userCode,
      verificationUri: authorization.verificationUri,
      verificationUriComplete: authorization.verificationUriComplete,
      idpHost: new URL(authorization.verificationUri).host,
      expiresAtMs,
      reason: options.reason,
    })
    const granted = await DeviceAuthorization.awaitGrant(
      discovery.token_endpoint,
      config.clientId,
      authorization,
      expiresAtMs,
      pacer,
      options.signal,
      allowLoopbackHttp,
    )
    const tokens: TokenSet = {
      accessToken: granted.access_token,
      refreshToken: granted.refresh_token ?? "",
      idToken: granted.id_token ?? undefined,
      expiresAt: Date.now() + granted.expires_in * 1000,
    }
    await verifySignIn(config, tokens, { startedAtSecs: Math.floor(startedMs / 1000) })
    return withApiAccessToken(config, tokens)
  }

  export const DEFAULT_EXPIRES_IN_SECS = OidcTokenEndpoint.DEFAULT_EXPIRES_IN_SECS
  export const TokenEndpointRejected = OidcTokenEndpoint.TokenEndpointRejected
  export const TokenResponseInvalid = OidcTokenEndpoint.TokenResponseInvalid

  async function withApiAccessToken(config: Config, tokens: TokenSet): Promise<TokenSet> {
    const endpoint = config.tokenExchangeEndpoint
    if (!endpoint) return tokens
    if (!tokens.idToken) throw new TokenResponseInvalid("Token exchange")
    const issued = await TokenExchange.exchange({
      tokenEndpoint: endpoint,
      clientId: config.clientId,
      subjectToken: tokens.idToken,
    })
    return { ...tokens, accessToken: issued.accessToken, expiresAt: issued.expiresAt }
  }

  export async function exchangeCode(config: Config, code: string, codeVerifier: string): Promise<TokenSet> {
    requireRedirectTransport(config.redirectUri)
    const discovery = await getDiscovery(config.discoveryUrl)
    const token = await OidcTokenEndpoint.post({
      endpoint: discovery.token_endpoint,
      label: "Token exchange",
      params: new URLSearchParams({
        client_id: config.clientId,
        grant_type: "authorization_code",
        code,
        redirect_uri: config.redirectUri,
        code_verifier: codeVerifier,
        scope: config.scopes.join(" "),
      }),
    })
    return withApiAccessToken(config, {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? "",
      idToken: token.id_token,
      expiresAt: OidcTokenEndpoint.expiresAtMs(token, Date.now()),
      scope: token.scope,
    })
  }

  export async function refreshTokens(config: Config, previous: TokenSet): Promise<TokenSet> {
    const discovery = await getDiscovery(config.discoveryUrl)
    const token = await OidcTokenEndpoint.post({
      endpoint: discovery.token_endpoint,
      label: "Token refresh",
      params: new URLSearchParams({
        client_id: config.clientId,
        grant_type: "refresh_token",
        refresh_token: previous.refreshToken,
        scope: config.scopes.join(" "),
      }),
    })
    if (token.id_token !== undefined) {
      IdTokenClaims.assertRefreshed(token.id_token, previous.idToken, {
        issuer: discovery.issuer,
        clientId: config.clientId,
        tenant: config.tenantId,
        nowSecs: Math.floor(Date.now() / 1000),
      })
    }
    return withApiAccessToken(config, {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? previous.refreshToken,
      idToken: token.id_token ?? previous.idToken,
      expiresAt: OidcTokenEndpoint.expiresAtMs(token, Date.now()),
      scope: token.scope,
    })
  }

  export function needsRefresh(tokenSet: TokenSet): boolean {
    if (Date.now() >= tokenSet.expiresAt - 5 * 60 * 1000) return true

    if (tokenSet.idToken) {
      const idExp = parseJwtExp(tokenSet.idToken)
      if (idExp !== null && Date.now() / 1000 >= idExp - 300) return true
    }

    return false
  }

  export async function getTokenEndpoint(config: Config): Promise<string> {
    const discovery = await getDiscovery(config.discoveryUrl)
    return discovery.token_endpoint
  }

  function parseJwtExp(jwt: string): number | null {
    try {
      const parts = jwt.split(".")
      if (parts.length !== 3) return null
      const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString())
      return typeof payload.exp === "number" ? payload.exp : null
    } catch {
      return null
    }
  }

  function base64UrlEncode(data: Uint8Array): string {
    return Buffer.from(data).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  }
}
