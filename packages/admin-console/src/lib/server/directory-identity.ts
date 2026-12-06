import { SERVICE_IDP_PREFIX } from "#lib/server/service-principal.ts"
import { INTEGRATION_IDP_PREFIX } from "#lib/server/integration-service-user.ts"

export const DIRECTORY_AUTH_SOURCE = "oidc"
const GUEST_UPN_MARKER = "#EXT#"
const ENTRA_GUEST_ACCOUNT = 1
const ENTRA_ISSUER_HOSTS: ReadonlySet<string> = new Set(["login.microsoftonline.com", "sts.windows.net"])
const TENANT_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type DirectoryCandidate = {
  readonly authSource: string
  readonly isGuest: boolean
  readonly email: string
  readonly idpUserId: string
}

export function isGuestClaims(claims: Readonly<Record<string, unknown>>): boolean {
  const upn = [claims.upn, claims.preferred_username, claims.unique_name].find(
    (value): value is string => typeof value === "string",
  )
  if (upn?.toUpperCase().includes(GUEST_UPN_MARKER)) return true
  if (claims.acct === ENTRA_GUEST_ACCOUNT) return true
  return typeof claims.iss === "string" && typeof claims.idp === "string" && entraForeignIdp(claims.iss, claims.idp)
}

function entraTenant(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (!ENTRA_ISSUER_HOSTS.has(parsed.hostname.toLowerCase())) return null
    return (
      parsed.pathname
        .split("/")
        .find((segment) => TENANT_SEGMENT.test(segment))
        ?.toLowerCase() ?? null
    )
  } catch {
    return null
  }
}

function entraForeignIdp(iss: string, idp: string): boolean {
  const home = entraTenant(iss)
  if (!home) return false
  return entraTenant(idp) !== home
}

export function isDirectoryMember(candidate: DirectoryCandidate): boolean {
  return (
    candidate.authSource === DIRECTORY_AUTH_SOURCE &&
    !candidate.isGuest &&
    !candidate.email.toUpperCase().includes(GUEST_UPN_MARKER) &&
    !candidate.idpUserId.startsWith(SERVICE_IDP_PREFIX) &&
    !candidate.idpUserId.startsWith(INTEGRATION_IDP_PREFIX)
  )
}
