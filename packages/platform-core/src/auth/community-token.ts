import z from "zod"
import { readCappedText } from "../http/capped-body"

export namespace CommunityToken {
  const MAX_REPLY_BYTES = 16 * 1024
  const OAUTH_CODE = z.string().regex(/^[a-z_]{1,64}$/)
  const RefusalBody = z.object({ error: OAUTH_CODE, reason: OAUTH_CODE.optional() })
  export const SCOPES = ["openid", "profile", "email", "groups"] as const

  export const TokenSet = z.object({
    accessToken: z.string().min(1),
    refreshToken: z.string().default(""),
    idToken: z.string().optional(),
    expiresAt: z.number(),
    scope: z.string().optional(),
  })
  export type TokenSet = z.infer<typeof TokenSet>

  export const DEFAULT_EXPIRES_IN_SECONDS = 3600

  const TokenResponse = z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().optional(),
    id_token: z.string().optional(),
    expires_in: z.number().int().nonnegative().default(DEFAULT_EXPIRES_IN_SECONDS),
    scope: z.string().optional(),
    token_type: z.string().refine((type) => type.toLowerCase() === "bearer"),
  })

  const REQUEST_TIMEOUT_MS = 30_000
  const DEFAULT_EXPIRY_BUFFER_SECONDS = 5 * 60

  function nowSeconds(): number {
    return Math.floor(Date.now() / 1000)
  }

  function safeJson(text: string): Record<string, unknown> | null {
    try {
      const value = JSON.parse(text || "{}")
      return value && typeof value === "object" ? (value as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  function normalise(data: z.infer<typeof TokenResponse>): TokenSet {
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? "",
      idToken: data.id_token,
      expiresAt: nowSeconds() + data.expires_in,
      scope: data.scope,
    }
  }

  function requireEndpoint(tokenEndpoint: string | null | undefined): string {
    if (!tokenEndpoint) throw new Error("Community token endpoint not configured")
    return tokenEndpoint
  }

  function decodeJwtPayload(token: string): Record<string, unknown> | null {
    const parts = token.split(".")
    if (parts.length !== 3 || !parts[1]) return null
    try {
      const json = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))
      const value = JSON.parse(json)
      return value && typeof value === "object" ? (value as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  export function jwtExpirySeconds(token: string): number | null {
    const payload = decodeJwtPayload(token)
    if (!payload || typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return null
    return payload.exp
  }

  export function isExpired(tokens: TokenSet, bufferSeconds = DEFAULT_EXPIRY_BUFFER_SECONDS): boolean {
    const now = nowSeconds()
    if (now + bufferSeconds >= tokens.expiresAt) return true
    if (tokens.idToken) {
      const idExp = jwtExpirySeconds(tokens.idToken)
      if (idExp === null) return true
      if (now + bufferSeconds >= idExp) return true
    }
    return false
  }

  export class RefreshRejected extends Error {
    constructor(
      readonly status: number,
      readonly error: string | null,
      readonly reason: string | null,
    ) {
      super(`Community token refresh failed: ${status}`)
      this.name = "CommunityRefreshRejected"
    }
  }

  function rejectionOf(status: number, raw: Record<string, unknown> | null): RefreshRejected {
    const parsed = RefusalBody.safeParse(raw)
    return parsed.success
      ? new RefreshRejected(status, parsed.data.error, parsed.data.reason ?? null)
      : new RefreshRejected(status, null, null)
  }

  export async function refreshTokens(
    tokenEndpoint: string | null | undefined,
    clientId: string,
    refreshToken: string,
  ): Promise<TokenSet> {
    const endpoint = requireEndpoint(tokenEndpoint)
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refreshToken,
    })

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      credentials: "omit",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    const text = (await readCappedText(response, MAX_REPLY_BYTES).catch(() => null)) ?? ""
    const raw = safeJson(text)
    if (!response.ok || (raw && typeof raw.error === "string")) {
      throw rejectionOf(response.status, raw)
    }

    const parsed = TokenResponse.safeParse(raw)
    if (!parsed.success) throw new Error(`Community token refresh failed: ${response.status}`)
    return { ...normalise(parsed.data), refreshToken: parsed.data.refresh_token ?? refreshToken }
  }

  export const REVOKE_TIMEOUT_MS = 5_000

  export type Revocation = {
    readonly endpoint: string | null | undefined
    readonly clientId: string
    readonly refreshToken: string
    readonly fetchFn?: typeof fetch
  }

  export async function revokeRefreshToken(input: Revocation): Promise<boolean> {
    if (!input.endpoint || !input.refreshToken) return false
    const body = new URLSearchParams({
      token: input.refreshToken,
      token_type_hint: "refresh_token",
      client_id: input.clientId,
    })
    const fetchFn = input.fetchFn ?? globalThis.fetch.bind(globalThis)
    try {
      const response = await fetchFn(input.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
      })
      await response.body?.cancel().catch(() => undefined)
      return response.ok
    } catch {
      return false
    }
  }
}
