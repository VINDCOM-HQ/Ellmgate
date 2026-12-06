import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"

let serverCsrfToken = ""

export function setServerCsrfToken(token: string): void {
  serverCsrfToken = token
}

export function getCsrfToken(): string {
  const name = ConsoleCookieNames.csrf(globalThis.location?.protocol === "https:")
  const fromCookie = ConsoleCookieNames.valueFrom(document.cookie, name) ?? ""
  if (fromCookie) {
    return decodeURIComponent(fromCookie)
  }
  return serverCsrfToken
}
