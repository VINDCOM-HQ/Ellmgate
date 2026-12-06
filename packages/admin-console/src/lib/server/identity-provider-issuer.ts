import { ProviderFactory } from "@vindcom/enterprise-core/oidc/provider-factory"
import { isIdentityProviderActive, type GatewayIdentityProvider } from "./identity-provider-types"
import { IdentityProviderStore } from "./identity-provider-store"
import { exchangesAtConsole } from "./token-exchange-providers"

const WELL_KNOWN_PATH = "/.well-known/openid-configuration"

export namespace IdentityProviderIssuer {
  export function of(identityProvider: GatewayIdentityProvider | null): string | null {
    if (!identityProvider || !isIdentityProviderActive(identityProvider)) return null
    const provider = identityProvider.provider.trim().toLowerCase()
    if (exchangesAtConsole(provider)) return null
    const discovery = ProviderFactory.discoveryUrlFor({ ...identityProvider, provider })
    if (!discovery?.endsWith(WELL_KNOWN_PATH)) return null
    return discovery.slice(0, -WELL_KNOWN_PATH.length)
  }

  export async function current(): Promise<string | null> {
    return of(await IdentityProviderStore.readForGateway())
  }
}
