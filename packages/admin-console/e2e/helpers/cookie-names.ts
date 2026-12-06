export const SECURE_COOKIES = process.env.SECURE_COOKIES !== "false"
export const SESSION_COOKIE = SECURE_COOKIES ? "__Host-session" : "__session"
export const CSRF_COOKIE = SECURE_COOKIES ? "__Host-csrf" : "__csrf"

export function sessionCookieFor(sessionId: string) {
  const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:5000"
  return {
    name: SESSION_COOKIE,
    value: sessionId,
    url: `${new URL(baseURL).origin}/`,
    httpOnly: true,
    secure: SECURE_COOKIES,
    sameSite: "Lax" as const,
  }
}
