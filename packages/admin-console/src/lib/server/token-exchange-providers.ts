export const TOKEN_EXCHANGE_PROVIDERS: ReadonlySet<string> = new Set(["google"])

export function exchangesAtConsole(provider: string | null | undefined): boolean {
  return TOKEN_EXCHANGE_PROVIDERS.has((provider ?? "").trim().toLowerCase())
}

export function hostedDomainOf(domain: string | null | undefined): string | null {
  const bare = domain
    ?.trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase()
  return bare && /^[a-z0-9.-]{1,253}$/.test(bare) ? bare : null
}
