import { ClaimExtractors } from "./claim-extractors"
import type { ProviderConfig, IdpType, ClaimMapping } from "./types"

export namespace ProviderFactory {
  interface SsoEnvVars {
    SSO_PROVIDER: string
    SSO_CLIENT_ID: string
    SSO_CLIENT_SECRET?: string
    SSO_TENANT_ID?: string
    SSO_DOMAIN?: string
    SSO_DISCOVERY_URL?: string
    SSO_SCOPES?: string
    SSO_CLAIM_USER_ID?: string
    SSO_CLAIM_EMAIL?: string
    SSO_CLAIM_GROUPS?: string
    SSO_ADDITIONAL_AUDIENCES?: string
    SSO_AGENT_CLIENT_IDS?: string
  }

  export interface DiscoveryInput {
    provider: string
    tenantDirectoryId?: string | null
    domain?: string | null
    discoveryUrl?: string | null
  }

  type DiscoveryParts = { tenantDirectoryId?: string; domain?: string; discoveryUrl?: string }

  const domainOrDiscovery = (p: DiscoveryParts) =>
    p.domain ? `https://${p.domain}/.well-known/openid-configuration` : p.discoveryUrl

  const DISCOVERY_BUILDERS: Record<string, (parts: DiscoveryParts) => string | undefined> = {
    entra: (p) =>
      p.tenantDirectoryId
        ? `https://login.microsoftonline.com/${p.tenantDirectoryId}/v2.0/.well-known/openid-configuration`
        : undefined,
    google: () => "https://accounts.google.com/.well-known/openid-configuration",
    okta: domainOrDiscovery,
    auth0: domainOrDiscovery,
    keycloak: domainOrDiscovery,
    oidc: (p) => p.discoveryUrl,
  }

  const present = (value: string | null | undefined): string | undefined => {
    const trimmed = value?.trim()
    return trimmed ? trimmed : undefined
  }

  const bareDomain = (value: string | null | undefined): string | undefined =>
    present(
      present(value)
        ?.replace(/^https?:\/\//i, "")
        .replace(/\/+$/, ""),
    )

  export function discoveryUrlFor(input: DiscoveryInput): string | undefined {
    const builder = DISCOVERY_BUILDERS[input.provider.toLowerCase().trim()]
    if (!builder) return undefined
    return builder({
      tenantDirectoryId: present(input.tenantDirectoryId),
      domain: bareDomain(input.domain),
      discoveryUrl: present(input.discoveryUrl),
    })
  }

  const DEFAULT_SCOPES: Record<string, readonly string[]> = {
    entra: ["openid", "profile", "email", "offline_access"],
    google: ["openid", "profile", "email"],
    okta: ["openid", "profile", "email", "offline_access"],
    auth0: ["openid", "profile", "email", "offline_access"],
    keycloak: ["openid", "profile", "email", "offline_access"],
    oidc: ["openid", "profile", "email", "offline_access"],
  }

  export function fromSsoEnvVars(vars: SsoEnvVars): ProviderConfig | null {
    const provider = vars.SSO_PROVIDER.toLowerCase().trim()
    const discoveryUrl = discoveryUrlFor({
      provider,
      tenantDirectoryId: vars.SSO_TENANT_ID,
      domain: vars.SSO_DOMAIN,
      discoveryUrl: vars.SSO_DISCOVERY_URL,
    })
    if (!discoveryUrl) return null

    const idpType = provider as IdpType
    const defaultScopes = DEFAULT_SCOPES[provider] ?? DEFAULT_SCOPES.oidc!

    const scopes = vars.SSO_SCOPES ? vars.SSO_SCOPES.split(" ").filter(Boolean) : Array.from(defaultScopes)

    if (provider === "google") {
      const idx = scopes.indexOf("offline_access")
      if (idx !== -1) scopes.splice(idx, 1)
    }

    const overrides: Partial<ClaimMapping> = {}
    if (vars.SSO_CLAIM_USER_ID) overrides.userId = vars.SSO_CLAIM_USER_ID
    if (vars.SSO_CLAIM_EMAIL) overrides.email = vars.SSO_CLAIM_EMAIL
    if (vars.SSO_CLAIM_GROUPS) overrides.groups = vars.SSO_CLAIM_GROUPS

    const additionalAudiences = [
      ...(vars.SSO_ADDITIONAL_AUDIENCES
        ? vars.SSO_ADDITIONAL_AUDIENCES.split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : []),
      ...(vars.SSO_AGENT_CLIENT_IDS
        ? vars.SSO_AGENT_CLIENT_IDS.split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : []),
    ]

    return {
      idpType,
      discoveryUrl,
      clientId: vars.SSO_CLIENT_ID,
      clientSecret: vars.SSO_CLIENT_SECRET,
      scopes,
      claimMapping: ClaimExtractors.mergeWithOverrides(idpType, overrides),
      tenantDirectoryId: vars.SSO_TENANT_ID,
      additionalAudiences,
    }
  }

  export function resolve(env: Record<string, string | undefined>): ProviderConfig | null {
    if (env.SSO_PROVIDER && env.SSO_CLIENT_ID) {
      return fromSsoEnvVars({
        SSO_PROVIDER: env.SSO_PROVIDER,
        SSO_CLIENT_ID: env.SSO_CLIENT_ID,
        SSO_CLIENT_SECRET: env.SSO_CLIENT_SECRET,
        SSO_TENANT_ID: env.SSO_TENANT_ID,
        SSO_DOMAIN: env.SSO_DOMAIN,
        SSO_DISCOVERY_URL: env.SSO_DISCOVERY_URL,
        SSO_SCOPES: env.SSO_SCOPES,
        SSO_CLAIM_USER_ID: env.SSO_CLAIM_USER_ID,
        SSO_CLAIM_EMAIL: env.SSO_CLAIM_EMAIL,
        SSO_CLAIM_GROUPS: env.SSO_CLAIM_GROUPS,
        SSO_ADDITIONAL_AUDIENCES: env.SSO_ADDITIONAL_AUDIENCES,
        SSO_AGENT_CLIENT_IDS: env.SSO_AGENT_CLIENT_IDS,
      })
    }

    return null
  }

  export function isSsoConfigured(env: Record<string, string | undefined>): boolean {
    return !!(env.SSO_PROVIDER && env.SSO_CLIENT_ID)
  }
}
