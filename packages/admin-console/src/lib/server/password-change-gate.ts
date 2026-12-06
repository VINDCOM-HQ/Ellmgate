import { ApiError } from "@vindcom/platform-core/http/api-error"
import { BrowserSessionPaths } from "#lib/browser-session-paths.ts"
import { IssuerPaths } from "#lib/issuer-paths.ts"

export namespace PasswordChangeGate {
  export const CODE = "password_change_required"
  export const MESSAGE = "Choose a new password before you continue. Your temporary password only lets you set one."
  export const PAGE_PATH = "/login/change-password"
  export const CHANGE_PASSWORD_API = BrowserSessionPaths.PASSWORD

  const ALLOWED_PAGES: ReadonlySet<string> = new Set([PAGE_PATH, "/login"])
  const STATIC_PREFIXES = ["/_app/", "/assets/"]

  export function allowsApi(pathname: string | null): boolean {
    return pathname === CHANGE_PASSWORD_API
  }

  export function pageRedirect(pathname: string): string | null {
    if (ALLOWED_PAGES.has(pathname) || IssuerPaths.isIssuerPath(pathname)) return null
    if (STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return null
    return PAGE_PATH
  }

  export function refusal(): ApiError {
    return new ApiError(403, MESSAGE, CODE)
  }
}
