import { webuiClientIdOf } from "./gateway-device-policy"
import type { GatewayIdentityProvider } from "./identity-provider-types"
import { exchangesAtConsole } from "./token-exchange-providers"

type ExchangeSource = Pick<
  GatewayIdentityProvider,
  "enabled" | "provider" | "adminClientId" | "agentClientIds" | "webuiClientId"
> & { readonly additionalAudiences?: readonly string[] }

export function consoleExchangeClientIds(identityProvider: ExchangeSource | null): string[] {
  if (!identityProvider || !exchangesAtConsole(identityProvider.provider)) return []
  const webui = webuiClientIdOf(identityProvider)
  return [...identityProvider.agentClientIds, ...(webui ? [webui] : [])]
}
