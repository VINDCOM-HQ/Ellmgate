import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"

export namespace CrossSiteRequestPolicy {
  export const CODE = "cross_site_request_forbidden"
  export const MESSAGE = "Cross-site request refused"

  export const COOKIE_FREE_ENDPOINTS: ReadonlySet<string> = new Set([
    "/api/oidc/token",
    AuthorizationChallenge.PATH,
    "/api/oidc/webui/token",
    "/api/oidc/revoke",
  ])

  const STATE_CHANGING: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"])
  const API_PREFIXES: readonly string[] = ["/api/", "/internal/", "/mcp/"]

  export type Reason = "cross_site" | "foreign_origin" | "no_origin_evidence"

  export type Verdict = { readonly kind: "allow" } | { readonly kind: "refuse"; readonly reason: Reason }

  export type Input = {
    readonly method: string
    readonly pathname: string
    readonly secFetchSite: string | null
    readonly origin: string | null
    readonly selfOrigins: readonly string[]
    readonly hasConsoleCookie: boolean
  }

  const ALLOW: Verdict = { kind: "allow" }

  export function isCookieFreeEndpoint(pathname: string): boolean {
    return COOKIE_FREE_ENDPOINTS.has(pathname)
  }

  export function isStateChanging(method: string): boolean {
    return STATE_CHANGING.has(method.toUpperCase())
  }

  function isApiPath(pathname: string): boolean {
    return API_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  }

  function sameOriginEvidence(input: Input): Verdict {
    const site = input.secFetchSite?.trim().toLowerCase()
    if (site) return site === "same-origin" ? ALLOW : { kind: "refuse", reason: "cross_site" }
    if (input.origin !== null) {
      return input.selfOrigins.includes(input.origin) ? ALLOW : { kind: "refuse", reason: "foreign_origin" }
    }
    return { kind: "refuse", reason: "no_origin_evidence" }
  }

  export function decide(input: Input): Verdict {
    if (!isStateChanging(input.method)) return ALLOW
    if (isCookieFreeEndpoint(input.pathname)) return ALLOW
    if (isApiPath(input.pathname) && !input.hasConsoleCookie) return ALLOW
    return sameOriginEvidence(input)
  }

  export function selfOrigins(configuredUrl: string | undefined, requestOrigin: string): readonly string[] {
    const configured = configuredUrl && URL.canParse(configuredUrl) ? new URL(configuredUrl).origin : null
    return [...new Set([configured, requestOrigin].filter((origin): origin is string => origin !== null))]
  }
}
