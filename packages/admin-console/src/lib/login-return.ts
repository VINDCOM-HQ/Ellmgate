export namespace LoginReturn {
  const UNSAFE_CHARACTERS = /[\\\u0000-\u001f\u007f]/
  const NON_CONSOLE_PREFIXES = ["/api/", "/internal/", "/auth/", "/login"]

  export function safePath(raw: string | null | undefined, origin: string): string | null {
    if (!raw || !raw.startsWith("/") || raw.startsWith("//") || UNSAFE_CHARACTERS.test(raw)) return null
    if (UNSAFE_CHARACTERS.test(safeDecode(raw))) return null
    try {
      const resolved = new URL(raw, origin)
      if (resolved.origin !== new URL(origin).origin) return null
      if (!isConsolePage(resolved.pathname)) return null
      return `${resolved.pathname}${resolved.search}${resolved.hash}`
    } catch {
      return null
    }
  }

  function isConsolePage(pathname: string): boolean {
    return !NON_CONSOLE_PREFIXES.some((prefix) => pathname === prefix.replace(/\/$/, "") || pathname.startsWith(prefix))
  }

  function safeDecode(raw: string): string {
    try {
      return decodeURIComponent(raw)
    } catch {
      return "\u0000"
    }
  }

  export type RedirectInput = {
    readonly authenticated: boolean
    readonly returnUrl: string | null
    readonly origin: string
  }

  export function redirectFor(input: RedirectInput): string | null {
    if (!input.authenticated) return null
    return safePath(input.returnUrl, input.origin) ?? "/"
  }
}
