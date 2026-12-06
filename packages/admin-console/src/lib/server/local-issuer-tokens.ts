import { nowMs } from "@vindcom/admin-console-core/clock"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { COMMUNITY_TOKEN_AUDIENCE } from "@vindcom/platform-core/auth/community-clients"
import { CredentialVersion } from "@vindcom/platform-core/auth/credential-version"
import { signLocalJwt, verifyLocalSignature } from "./local-issuer"

export namespace LocalTokens {
  export const ACCESS_TOKEN_TYP = "at+jwt"
  export const ID_TOKEN_TYP = "JWT"
  export const API_AUDIENCE = COMMUNITY_TOKEN_AUDIENCE
  export const SCOPES = ["openid", "profile", "email", "groups", "offline_access"] as const
  export const DEFAULT_SCOPE = "openid profile email groups"
  const DEFAULT_TTL_SECONDS = 3600
  const MAX_SCOPE_LENGTH = 1024

  export function normaliseScope(raw: string | null | undefined): string | null {
    const requested = (raw ?? "").trim()
    if (requested.length === 0) return DEFAULT_SCOPE
    if (requested.length > MAX_SCOPE_LENGTH) return null
    const values = [...new Set(requested.split(/ +/))]
    const known: readonly string[] = SCOPES
    return values.every((value) => known.includes(value)) ? values.join(" ") : null
  }
  const FUTURE_SKEW_SECONDS = 60

  export type Subject = {
    readonly issuer: string
    readonly subject: string
    readonly tenantId: string
    readonly groups: readonly string[]
    readonly email?: string
    readonly clientId: string
    readonly authTime: number
    readonly ttlSeconds?: number
  }

  export type AccessInput = Subject & {
    readonly scope?: string
    readonly credentialVersion: number
  }

  export type IdInput = Subject & {
    readonly nonce?: string
  }

  export type Issued = { readonly token: string; readonly expiresAt: number }

  function lifetime(input: Subject, now: number): { iat: number; exp: number } {
    return { iat: now, exp: now + (input.ttlSeconds ?? DEFAULT_TTL_SECONDS) }
  }

  function identity(input: Subject): Record<string, unknown> {
    return {
      iss: input.issuer,
      sub: input.subject,
      tid: input.tenantId,
      groups: [...input.groups],
      auth_time: input.authTime,
      ...(input.email ? { email: input.email } : {}),
    }
  }

  export function accessClaims(input: AccessInput, now: number, jti: string): Record<string, unknown> {
    return {
      ...identity(input),
      aud: API_AUDIENCE,
      client_id: input.clientId,
      scope: input.scope ?? DEFAULT_SCOPE,
      jti,
      [CredentialVersion.CLAIM]: input.credentialVersion,
      ...lifetime(input, now),
    }
  }

  export function idClaims(input: IdInput, now: number): Record<string, unknown> {
    return {
      ...identity(input),
      aud: input.clientId,
      azp: input.clientId,
      ...(input.nonce ? { nonce: input.nonce } : {}),
      ...lifetime(input, now),
    }
  }

  function nowSeconds(): number {
    return Math.floor(nowMs() / 1000)
  }

  export async function issueAccessToken(input: AccessInput): Promise<Issued> {
    const claims = accessClaims(input, nowSeconds(), randomUUID())
    return { token: await signLocalJwt(claims, ACCESS_TOKEN_TYP), expiresAt: Number(claims.exp) }
  }

  export async function issueIdToken(input: IdInput): Promise<Issued> {
    const claims = idClaims(input, nowSeconds())
    return { token: await signLocalJwt(claims, ID_TOKEN_TYP), expiresAt: Number(claims.exp) }
  }

  const Seconds = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

  const AccessClaims = z.object({
    iss: z.string().min(1),
    aud: z.literal(API_AUDIENCE),
    sub: z.string().min(1).max(320),
    tid: z.string().min(1).max(64),
    client_id: z.string().min(1).max(256),
    jti: z.string().min(1).max(128),
    iat: Seconds,
    exp: Seconds,
    auth_time: Seconds.optional(),
    groups: z.array(z.string().max(512)).max(1024).default([]),
    email: z.string().max(320).optional(),
    scope: z.string().max(1024).optional(),
    [CredentialVersion.CLAIM]: CredentialVersion.Version,
  })

  export type AccessClaims = {
    readonly sub: string
    readonly tid: string
    readonly groups: string[]
    readonly email?: string
    readonly clientId: string
    readonly cv: number
  }

  export function admitAccessClaims(payload: unknown, issuer: string, now: number): AccessClaims {
    const parsed = AccessClaims.safeParse(payload)
    if (!parsed.success) throw new Error("malformed access token claims")
    const claims = parsed.data
    if (claims.iss !== issuer) throw new Error("untrusted issuer")
    if (claims.exp < now) throw new Error("token expired")
    if (claims.iat > now + FUTURE_SKEW_SECONDS) throw new Error("token issued in the future")
    return {
      sub: claims.sub,
      tid: claims.tid,
      groups: claims.groups,
      ...(claims.email === undefined ? {} : { email: claims.email }),
      clientId: claims.client_id,
      cv: claims[CredentialVersion.CLAIM],
    }
  }

  export async function verifyAccessToken(token: string, issuer: string): Promise<AccessClaims> {
    const payload = await verifyLocalSignature(token, ACCESS_TOKEN_TYP)
    return admitAccessClaims(payload, issuer, nowSeconds())
  }
}
