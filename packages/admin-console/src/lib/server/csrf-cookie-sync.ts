import type { Cookies } from "@sveltejs/kit"
import { cookieSameSite, isSecureCookies } from "#runtime-env"
import type { SessionData } from "#lib/server/session-store.ts"
import { csrfCookieName } from "#lib/server/session-cookies.ts"

export function ensureCsrfCookie(cookies: Cookies, session: SessionData): void {
  const existing = cookies.get(csrfCookieName())
  if (existing === session.csrfToken) {
    return
  }

  cookies.set(csrfCookieName(), session.csrfToken, {
    path: "/",
    httpOnly: false,
    secure: isSecureCookies(),
    sameSite: cookieSameSite(),
    maxAge: Math.ceil(session.absoluteTimeoutMs / 1000),
  })
}
