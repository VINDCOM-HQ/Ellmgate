export interface GatewayIdentityProvider {
  provider: string
  adminClientId: string
  agentClientIds: readonly string[]
  webuiClientId?: string | null
  additionalAudiences: readonly string[]
  tenantDirectoryId: string | null
  domain: string | null
  discoveryUrl: string | null
  claimUserId: string | null
  enabled: boolean
}

export type IdentityProviderActivation = Pick<GatewayIdentityProvider, "enabled" | "provider" | "adminClientId">

export function isIdentityProviderActive(identityProvider: IdentityProviderActivation | null): boolean {
  return Boolean(identityProvider?.enabled && identityProvider.provider.trim() && identityProvider.adminClientId.trim())
}
