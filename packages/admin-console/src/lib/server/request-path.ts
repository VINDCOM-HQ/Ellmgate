import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
import { CrossSiteRequestPolicy } from "#lib/server/cross-site-request-policy.ts"

const ENCODED_PATH_DELIMITER = /%(?:2f|5c|2e)/i
const PRESERVED_ENCODED_PERCENT = "%25"
const API_PREFIX = "/api/"
const INTERNAL_PREFIX = "/internal/"
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F]/

export function routingPathname(rawPathname: string): string | null {
  try {
    return rawPathname.split(PRESERVED_ENCODED_PERCENT).map(decodeURI).join(PRESERVED_ENCODED_PERCENT)
  } catch {
    return null
  }
}

export function hasEncodedPathDelimiter(rawPathname: string): boolean {
  return ENCODED_PATH_DELIMITER.test(rawPathname)
}

export function isApiPath(pathname: string): boolean {
  return pathname.startsWith(API_PREFIX)
}

export function isInternalPath(pathname: string): boolean {
  return pathname.startsWith(INTERNAL_PREFIX)
}

export function isGuardedPath(pathname: string): boolean {
  return (
    isApiPath(pathname) ||
    isInternalPath(pathname) ||
    pathname.startsWith("/mcp/") ||
    pathname === "/health" ||
    pathname === "/ready"
  )
}

const CSRF_EXEMPT_PATHS: ReadonlySet<string> = new Set([
  ...BrowserSessionPaths.PRE_SESSION,
  ...CrossSiteRequestPolicy.COOKIE_FREE_ENDPOINTS,
])
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase())
}

export function requiresNoStore(input: { guardedPath: boolean; method: string; hasSessionCookie: boolean }): boolean {
  return input.guardedPath || input.hasSessionCookie || !isSafeMethod(input.method)
}

export function requiresCsrfCheck(pathname: string, method: string): boolean {
  if (!isGuardedPath(pathname) || pathname === "/health" || pathname === "/ready") return false
  if (isSafeMethod(method)) return false
  return !CSRF_EXEMPT_PATHS.has(pathname)
}

export type RequestPathDecision = { kind: "route"; pathname: string } | { kind: "reject"; status: 400; error: string }

export function auditPathname(rawPathname: string): string {
  const decision = decideRequestPath(rawPathname)
  return decision.kind === "route" ? decision.pathname : rawPathname
}

export function decideRequestPath(rawPathname: string): RequestPathDecision {
  const pathname = routingPathname(rawPathname)
  if (pathname === null) {
    return { kind: "reject", status: 400, error: "Malformed request path" }
  }
  if (CONTROL_CHARACTER.test(pathname)) {
    return { kind: "reject", status: 400, error: "Control characters are not allowed" }
  }
  if ((isApiPath(pathname) || isInternalPath(pathname)) && hasEncodedPathDelimiter(rawPathname)) {
    return { kind: "reject", status: 400, error: "Encoded path delimiters are not allowed" }
  }
  return { kind: "route", pathname }
}

export function routedPathOf(request: Request): string | null {
  const decision = decideRequestPath(new URL(request.url).pathname)
  return decision.kind === "route" ? decision.pathname : null
}
