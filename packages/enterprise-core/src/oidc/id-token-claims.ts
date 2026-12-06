import z from "zod"

export namespace IdTokenClaims {
  const CLOCK_SKEW_SECS = 60
  const ENTRA_TENANT_TEMPLATE = "{tenantid}"

  export const MESSAGES = {
    mismatched: "The sign-in response did not match this sign-in request",
    not_for_this_app: "The identity provider issued a token that is not valid for this app",
    stale_sign_in:
      "Your identity provider reused an earlier sign-in, but a fresh sign-in is required. Sign out of your identity provider in the browser you used, then try again.",
    tenant_not_configured:
      "Your identity provider's discovery address serves many tenants, but no tenant ID is configured for this deployment. Ask IT to use the tenant-specific discovery address.",
  } as const

  export type Refusal = keyof typeof MESSAGES

  export type Verdict = { readonly ok: true } | { readonly ok: false; readonly reason: Refusal }

  export type Expectations = {
    readonly issuer: string
    readonly clientId: string
    readonly tenant?: string
    readonly nowSecs: number
    readonly authenticatedAfterSecs?: number
  }

  export class Refused extends Error {
    readonly reason: Refusal
    constructor(reason: Refusal) {
      super(MESSAGES[reason])
      this.name = "IdTokenRefused"
      this.reason = reason
    }
  }

  const Claims = z.object({
    iss: z.string().optional().catch(undefined),
    aud: z
      .union([z.string(), z.array(z.unknown())])
      .optional()
      .catch(undefined),
    azp: z.string().optional().catch(undefined),
    sub: z.string().optional().catch(undefined),
    tid: z.string().optional().catch(undefined),
    nonce: z.string().optional().catch(undefined),
    exp: z.number().int().nonnegative().optional().catch(undefined),
    auth_time: z.number().int().nonnegative().optional().catch(undefined),
  })
  type Claims = z.infer<typeof Claims>

  const refuse = (reason: Refusal): Verdict => ({ ok: false, reason })
  const ACCEPTED: Verdict = { ok: true }

  function payload(idToken: string | undefined): Claims | null {
    const encoded = idToken?.split(".")[1]
    if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null
    try {
      const parsed = Claims.safeParse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  const withoutTrailingSlash = (value: string) => value.replace(/\/+$/, "")

  function resolvedIssuer(claims: Claims, expected: Expectations): string | null | "tenant_not_configured" {
    if (!expected.issuer.includes(ENTRA_TENANT_TEMPLATE)) return expected.issuer
    const configured = expected.tenant?.trim()
    if (!configured) return "tenant_not_configured"
    const issuedFor = claims.tid
    if (!issuedFor || issuedFor.toLowerCase() !== configured.toLowerCase()) return null
    return expected.issuer.replace(ENTRA_TENANT_TEMPLATE, issuedFor)
  }

  function audienceMatches(claims: Claims, clientId: string): boolean {
    const audience = claims.aud
    if (typeof audience === "string") return audience === clientId
    if (!Array.isArray(audience)) return false
    const listed = audience.includes(clientId)
    const authorised = audience.length === 1 || claims.azp === clientId
    return listed && authorised
  }

  function authTimeVerdict(claims: Claims, expected: Expectations): Verdict {
    const authenticatedAt = claims.auth_time
    if (authenticatedAt === undefined) return ACCEPTED
    if (authenticatedAt > expected.nowSecs + CLOCK_SKEW_SECS) return refuse("not_for_this_app")
    const after = expected.authenticatedAfterSecs
    if (after !== undefined && authenticatedAt + CLOCK_SKEW_SECS < after) return refuse("stale_sign_in")
    return ACCEPTED
  }

  export function verify(idToken: string | undefined, expected: Expectations): Verdict {
    const claims = payload(idToken)
    if (!claims) return refuse("mismatched")
    if (claims.iss === undefined) return refuse("not_for_this_app")
    const issuer = resolvedIssuer(claims, expected)
    if (issuer === "tenant_not_configured") return refuse("tenant_not_configured")
    const issuerOk = issuer !== null && withoutTrailingSlash(claims.iss) === withoutTrailingSlash(issuer)
    if (!issuerOk || !audienceMatches(claims, expected.clientId)) return refuse("not_for_this_app")
    if (claims.exp === undefined || claims.exp + CLOCK_SKEW_SECS <= expected.nowSecs) return refuse("mismatched")
    return authTimeVerdict(claims, expected)
  }

  export function assertValid(idToken: string | undefined, expected: Expectations): void {
    const verdict = verify(idToken, expected)
    if (!verdict.ok) throw new Refused(verdict.reason)
  }

  export function assertRefreshed(
    refreshedIdToken: string,
    previousIdToken: string | undefined,
    expected: Expectations,
  ): void {
    assertValid(refreshedIdToken, expected)
    if (previousIdToken === undefined) return
    const subject = payload(refreshedIdToken)?.sub
    if (subject === undefined || subject !== payload(previousIdToken)?.sub) throw new Refused("mismatched")
  }

  export function nonceMatches(idToken: string | undefined, expectedNonce: string): boolean {
    const nonce = payload(idToken)?.nonce
    return expectedNonce !== "" && nonce === expectedNonce
  }
}
