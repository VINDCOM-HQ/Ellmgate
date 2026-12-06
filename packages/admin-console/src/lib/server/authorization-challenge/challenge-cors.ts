import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { spaOAuthAllowedOrigins } from "../oauth-spa-redirect-allowlist"

export namespace ChallengeCors {
  const NATIVE_SCHEME = "tauri:"

  export const PATHS: ReadonlySet<string> = new Set([AuthorizationChallenge.PATH, "/api/oidc/revoke"])

  export function applies(pathname: string): boolean {
    return PATHS.has(pathname)
  }

  export function allowedOrigin(request: Request): string | null {
    const origin = request.headers.get("Origin")
    if (!origin || origin === "null" || !URL.canParse(origin)) return null
    if (new URL(origin).protocol === NATIVE_SCHEME) return null
    return spaOAuthAllowedOrigins().has(origin) ? origin : null
  }

  export function headers(request: Request): Record<string, string> {
    const origin = allowedOrigin(request)
    const base: Record<string, string> = {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Expose-Headers": "Retry-After",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    }
    return origin ? { ...base, "Access-Control-Allow-Origin": origin } : base
  }
}
