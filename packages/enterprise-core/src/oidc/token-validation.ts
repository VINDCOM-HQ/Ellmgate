import z from "zod"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { readCappedText } from "@vindcom/platform-core/http/capped-body"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { OIDC_USER_AGENT } from "./user-agent"
import type { ConsoleLogger } from "@vindcom/platform-core/enterprise-contracts/console-host"
import type { ValidationConfig, ClaimMapping, IdpType, NormalizedClaims } from "./types"

export namespace OidcToken {
  export const Claims = z
    .object({
      iss: z.string(),
      sub: z.string(),
      aud: z.string().or(z.array(z.string())),
      exp: z.number(),
      iat: z.number(),
      nbf: z.number().optional(),
    })
    .passthrough()
    .meta({ ref: "OidcClaims" })

  export type Claims = z.infer<typeof Claims>

  export type TokenErrorCode =
    | "token_malformed"
    | "token_signature"
    | "token_expired"
    | "token_issuer"
    | "token_audience"
    | "token_missing_claim"

  export class TokenError extends Error {
    constructor(
      readonly code: TokenErrorCode,
      message: string,
    ) {
      super(message)
      this.name = "TokenError"
    }
  }

  const MAX_JWKS_KEYS = 100

  function jsonOrNull(text: string): unknown {
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }

  const JwkKey = z.object({
    kid: z.string(),
    kty: z.string(),
    use: z.string().optional(),
    alg: z.string().optional(),
    n: z.string().optional(),
    e: z.string().optional(),
    x5c: z.array(z.string()).optional(),
  })
  type JwkKey = z.infer<typeof JwkKey>

  export const Jwks = z.object({ keys: z.array(JwkKey).max(MAX_JWKS_KEYS) })
  export const MAX_JWKS_BYTES = 256 * 1024

  function isSigningKey(key: JwkKey): key is JwkKey & { n: string; e: string } {
    return (
      key.kty === "RSA" &&
      (key.use === undefined || key.use === "sig") &&
      (key.alg === undefined || key.alg === "RS256") &&
      typeof key.n === "string" &&
      key.n.length > 0 &&
      typeof key.e === "string" &&
      key.e.length > 0
    )
  }

  interface JwksCache {
    keys: JwkKey[]
    fetchedAt: number
  }

  const jwksCacheMap = new Map<string, JwksCache>()
  const JWKS_CACHE_TTL_MS = 5 * 60 * 1000
  const warnedIssuerForTenantFallback = new Set<string>()

  export type WarningLogger = Pick<ConsoleLogger, "warn">

  const NO_WARNINGS: WarningLogger = { warn: () => undefined }
  const warnings: { logger: WarningLogger } = { logger: NO_WARNINGS }

  export function bindWarningLogger(logger: WarningLogger): void {
    warnings.logger = logger
  }

  export function unbindWarningLogger(): void {
    warnings.logger = NO_WARNINGS
  }

  const lastForceRefreshMap = new Map<string, number>()
  const FORCE_REFRESH_COOLDOWN_MS = 30_000

  export async function fetchJwks(jwksUri: string): Promise<JwkKey[]> {
    const now = Date.now()
    const cached = jwksCacheMap.get(jwksUri)
    if (cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
      return cached.keys
    }

    return fetchJwksFromNetwork(jwksUri)
  }

  export async function forceRefreshJwks(jwksUri: string): Promise<JwkKey[]> {
    const now = Date.now()
    const lastRefresh = lastForceRefreshMap.get(jwksUri) ?? 0
    if (now - lastRefresh < FORCE_REFRESH_COOLDOWN_MS) {
      const cached = jwksCacheMap.get(jwksUri)
      if (cached) return cached.keys
    }
    lastForceRefreshMap.set(jwksUri, now)
    return fetchJwksFromNetwork(jwksUri)
  }

  async function fetchJwksFromNetwork(jwksUri: string): Promise<JwkKey[]> {
    const response = await UrlValidation.safeFetchPinned(
      jwksUri,
      { signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json" } },
      { maxRedirects: 0, userAgent: OIDC_USER_AGENT },
    )

    if (!response.ok) {
      throw new Error(`JWKS fetch failed with status ${response.status}`)
    }

    const text = await readCappedText(response, MAX_JWKS_BYTES)
    const parsed = text === null ? null : Jwks.safeParse(jsonOrNull(text))
    if (!parsed?.success) throw new Error("JWKS reply is not a valid key set")
    jwksCacheMap.set(jwksUri, { keys: parsed.data.keys, fetchedAt: Date.now() })
    return parsed.data.keys
  }

  export async function verifyAndDecode(token: string, config: ValidationConfig): Promise<Claims> {
    const parts = token.split(".")
    if (parts.length !== 3) {
      throw new TokenError("token_malformed", "Invalid JWT: expected 3 parts")
    }

    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string]

    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf-8")) as { kid?: string; alg?: string }

    if (header.alg !== "RS256") {
      throw new TokenError("token_malformed", "Unsupported JWT algorithm")
    }

    let keys = await fetchJwks(config.jwksUri)
    let key = keys.find((k) => k.kid === header.kid && isSigningKey(k))

    if (!key) {
      keys = await forceRefreshJwks(config.jwksUri)
      key = keys.find((k) => k.kid === header.kid && isSigningKey(k))
      if (!key) {
        throw new TokenError("token_signature", "No matching signing key found")
      }
    }

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      { kty: key.kty, n: key.n, e: key.e },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    )

    const signatureBytes = Buffer.from(signaturePart, "base64url")
    const signedContent = new TextEncoder().encode(`${headerPart}.${payloadPart}`)

    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signatureBytes, signedContent)

    if (!valid) {
      throw new TokenError("token_signature", "JWT signature verification failed")
    }

    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf-8"))
    const claims = Claims.parse(payload)

    const validation = validateClaims(claims, config)
    if (!validation.valid) {
      throw new TokenError(validation.code ?? "token_malformed", validation.error ?? "Claims validation failed")
    }

    return claims
  }

  export function decodePayload(token: string): Claims {
    const parts = token.split(".")
    if (parts.length !== 3) {
      throw new Error("Invalid JWT: expected 3 parts")
    }
    const payloadPart = parts[1] as string
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf-8"))
    return Claims.parse(payload)
  }

  function hasText(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0
  }

  function tokenType(token: string): string | undefined | null {
    const headerPart = token.split(".", 1)[0] ?? ""
    const header = jsonOrNull(Buffer.from(headerPart, "base64url").toString("utf8"))
    if (typeof header !== "object" || !header || Array.isArray(header)) return null
    if (!("typ" in header)) return undefined
    return typeof header.typ === "string" ? header.typ.toLowerCase() : null
  }

  function hasProviderAccessMarker(claims: Record<string, unknown>, provider: IdpType): boolean {
    switch (provider) {
      case "entra":
        return hasText(claims.scp)
      case "keycloak":
        return claims.typ === "Bearer"
      case "okta":
        return Array.isArray(claims.scp) && claims.scp.length > 0 && claims.scp.every(hasText)
      case "auth0":
        return hasText(claims.scope)
      default:
        return false
    }
  }

  export function isAccessToken(token: string, claims: Record<string, unknown>, provider: IdpType): boolean {
    const type = tokenType(token)
    if (type === "at+jwt" || type === "application/at+jwt") {
      return typeof claims.iat === "number" && hasText(claims.client_id) && hasText(claims.jti)
    }
    return (type === undefined || type === "jwt") && hasProviderAccessMarker(claims, provider)
  }

  export function isBrowserIdToken(
    token: string,
    claims: Record<string, unknown>,
    clientId: string,
    provider: IdpType,
  ): boolean {
    const type = tokenType(token)
    if ((type !== undefined && type !== "jwt") || hasProviderAccessMarker(claims, provider)) return false
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    return audiences.length === 1 && audiences[0] === clientId && (claims.azp === undefined || claims.azp === clientId)
  }

  export function validateClaims(
    claims: Claims,
    config: ValidationConfig,
  ): { valid: boolean; error?: string; code?: TokenErrorCode } {
    const now = Math.floor((config.nowMs ?? Date.now()) / 1000)
    const skew = config.clockSkewToleranceSecs ?? 30

    if (claims.exp + skew < now) {
      return { valid: false, error: "Token expired", code: "token_expired" }
    }

    if (claims.nbf && claims.nbf > now + skew) {
      return { valid: false, error: "Token not yet valid", code: "token_expired" }
    }

    if (claims.iss !== config.issuer) {
      return { valid: false, error: "Invalid issuer", code: "token_issuer" }
    }

    const audiences = config.allowedAudiences ?? [config.clientId]
    const tokenAud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    const hasValidAudience = tokenAud.some((a) => audiences.includes(a))
    if (!hasValidAudience) {
      return { valid: false, error: "Invalid audience", code: "token_audience" }
    }

    return { valid: true }
  }

  export function extractClaims(
    rawClaims: Record<string, unknown>,
    mapping: ClaimMapping,
    fallbackTenantDirectoryId?: string,
  ): NormalizedClaims {
    const userId = String(rawClaims[mapping.userId] ?? "")
    const email = String(
      rawClaims[mapping.email] ?? (mapping.emailFallback ? rawClaims[mapping.emailFallback] : "") ?? "",
    )
    const displayName = String(rawClaims[mapping.displayName] ?? "")

    const rawGroups = mapping.groups ? rawClaims[mapping.groups] : undefined
    const groups = Array.isArray(rawGroups) ? ReservedGroups.withoutReserved(rawGroups) : []

    const tenantDirectoryId = mapping.tenantId
      ? String(rawClaims[mapping.tenantId] ?? fallbackTenantDirectoryId ?? "")
      : String(fallbackTenantDirectoryId ?? rawClaims["iss"] ?? "")

    if (!mapping.tenantId && !fallbackTenantDirectoryId && rawClaims["iss"]) {
      const issStr = typeof rawClaims["iss"] === "string" ? rawClaims["iss"] : "(non-string)"
      if (!warnedIssuerForTenantFallback.has(issStr)) {
        warnedIssuerForTenantFallback.add(issStr)
        warnings.logger.warn("oidc issuer used as tenant directory id; set SSO_TENANT_ID", {
          event: "oidc_issuer_tenant_fallback",
          issuer: issStr,
        })
      }
    }

    const claimNames = rawClaims._claim_names as Record<string, string> | undefined
    const hasGroupOverage = !!claimNames?.groups
    const groupsOmittedByProvider = rawClaims.hasgroups === true || rawClaims.hasgroups === "true"
    const groupsClaimComplete = Array.isArray(rawGroups) && !hasGroupOverage && !groupsOmittedByProvider

    return {
      userId,
      email,
      displayName,
      groups,
      tenantDirectoryId,
      hasGroupOverage,
      groupsClaimComplete,
      raw: rawClaims as Record<string, unknown>,
    }
  }

  export function clearJwksCache(): void {
    jwksCacheMap.clear()
  }
}
