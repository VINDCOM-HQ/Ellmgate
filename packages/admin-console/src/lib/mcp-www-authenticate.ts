const RESOURCE_METADATA_QUOTED = /resource_metadata\s*=\s*"([^"]+)"/i
const RESOURCE_METADATA_BARE = /resource_metadata\s*=\s*([^\s,]+)/i

export function parseWwwAuthenticateResourceMetadata(header: string | null): string | null {
  if (!header) return null
  const match = RESOURCE_METADATA_QUOTED.exec(header) ?? RESOURCE_METADATA_BARE.exec(header)
  return match?.[1] ?? null
}

export function hasAuthenticationChallenge(header: string | null): boolean {
  return typeof header === "string" && header.trim().length > 0
}

export function advertisesProtectedResourceMetadata(header: string | null): boolean {
  const candidate = parseWwwAuthenticateResourceMetadata(header)
  if (!candidate) return false
  try {
    return new URL(candidate).protocol === "https:"
  } catch {
    return false
  }
}
