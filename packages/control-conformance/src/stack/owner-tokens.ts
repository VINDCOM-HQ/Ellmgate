import { z } from "zod"
import type { IssuedTokens } from "../webui/sign-in"

export const OWNER_TOKEN_MARGIN_MS = 120_000

export type OwnerClient = "webui" | "engine"

export type HeldToken = {
  readonly accessToken: string
  readonly refreshToken: string | null
  readonly expiresAtMs: number
}

export type OwnerTokenDeps = {
  readonly now: () => number
  readonly signIn: (client: OwnerClient) => Promise<IssuedTokens>
  readonly refresh: (client: OwnerClient, refreshToken: string) => Promise<IssuedTokens | null>
  readonly initial?: Readonly<Partial<Record<OwnerClient, HeldToken>>>
  readonly onChange?: (client: OwnerClient, token: HeldToken | null) => void
}

export type OwnerTokenUse = { readonly signIns: number; readonly refreshes: number; readonly reuses: number }

const Claims = z.object({ exp: z.number().int().positive() }).passthrough()

export function tokenExpiry(accessToken: string): number | null {
  const payload = accessToken.split(".")[1]
  if (payload === undefined) return null
  try {
    const claims = Claims.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")))
    return claims.success ? claims.data.exp * 1000 : null
  } catch {
    return null
  }
}

export function held(tokens: IssuedTokens, issuedAtMs: number): HeldToken {
  const fromClaims = tokenExpiry(tokens.accessToken)
  const fromLifetime = tokens.expiresInSeconds === null ? null : issuedAtMs + tokens.expiresInSeconds * 1000
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAtMs: fromClaims ?? fromLifetime ?? issuedAtMs,
  }
}

export function stillUsable(token: HeldToken | undefined, nowMs: number): token is HeldToken {
  return token !== undefined && nowMs < token.expiresAtMs - OWNER_TOKEN_MARGIN_MS
}

export class OwnerTokens {
  private readonly tokens = new Map<OwnerClient, HeldToken>()
  private readonly pending = new Map<OwnerClient, Promise<HeldToken>>()
  private counts: OwnerTokenUse = { signIns: 0, refreshes: 0, reuses: 0 }

  constructor(private readonly deps: OwnerTokenDeps) {
    for (const client of ["webui", "engine"] as const) {
      const initial = deps.initial?.[client]
      if (initial !== undefined) this.tokens.set(client, initial)
    }
  }

  get use(): OwnerTokenUse {
    return this.counts
  }

  secrets(): readonly string[] {
    return [...this.tokens.values()].flatMap((token) =>
      token.refreshToken === null ? [token.accessToken] : [token.accessToken, token.refreshToken],
    )
  }

  async token(client: OwnerClient): Promise<string> {
    const current = this.tokens.get(client)
    if (stillUsable(current, this.deps.now())) {
      this.counts = { ...this.counts, reuses: this.counts.reuses + 1 }
      return current.accessToken
    }
    const running = this.pending.get(client) ?? this.renew(client, current)
    this.pending.set(client, running)
    try {
      return (await running).accessToken
    } finally {
      if (this.pending.get(client) === running) this.pending.delete(client)
    }
  }

  forget(client: OwnerClient): void {
    this.tokens.delete(client)
    this.deps.onChange?.(client, null)
  }

  async refreshed(client: OwnerClient): Promise<string | null> {
    const refreshToken = this.tokens.get(client)?.refreshToken ?? null
    if (refreshToken === null) return null
    const issuedAt = this.deps.now()
    const refreshed = await this.deps.refresh(client, refreshToken).catch(() => null)
    if (refreshed === null) return null
    this.counts = { ...this.counts, refreshes: this.counts.refreshes + 1 }
    return this.keep(client, held({ ...refreshed, refreshToken: refreshed.refreshToken ?? refreshToken }, issuedAt))
      .accessToken
  }

  private async renew(client: OwnerClient, current: HeldToken | undefined): Promise<HeldToken> {
    const refreshed =
      current?.refreshToken === null || current === undefined
        ? null
        : await this.deps.refresh(client, current.refreshToken).catch(() => null)
    const issuedAt = this.deps.now()
    if (refreshed !== null) {
      this.counts = { ...this.counts, refreshes: this.counts.refreshes + 1 }
      return this.keep(
        client,
        held({ ...refreshed, refreshToken: refreshed.refreshToken ?? current?.refreshToken ?? null }, issuedAt),
      )
    }
    const signedIn = await this.deps.signIn(client)
    this.counts = { ...this.counts, signIns: this.counts.signIns + 1 }
    return this.keep(client, held(signedIn, issuedAt))
  }

  private keep(client: OwnerClient, token: HeldToken): HeldToken {
    this.tokens.set(client, token)
    this.deps.onChange?.(client, token)
    return token
  }
}
