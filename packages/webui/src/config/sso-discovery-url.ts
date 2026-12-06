export function buildSsoDiscoveryUrl(provider: string, tenantId?: string, domain?: string): string {
  switch (provider) {
    case "entra":
      return tenantId ? `https://login.microsoftonline.com/${tenantId}/v2.0/.well-known/openid-configuration` : ""
    case "google":
      return "https://accounts.google.com/.well-known/openid-configuration"
    case "okta":
    case "auth0":
    case "keycloak":
      return domain ? `https://${domain}/.well-known/openid-configuration` : ""
    default:
      return ""
  }
}

export function resolveSsoDiscoveryUrl(input: {
  readonly provider: string
  readonly explicit: string
  readonly tenantId: string
  readonly domain: string
}): string {
  return input.explicit || buildSsoDiscoveryUrl(input.provider, input.tenantId, input.domain)
}
