import type {
  WebuiEnterpriseHost,
  WebuiEnterprisePageHost,
  WebuiGatewayRequest,
  WebuiPersonaPermission,
} from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import { createGatewayClient } from "@/api/gateway-client"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"

export type WebuiEnterprisePageHostInput = {
  readonly baseUrl: string
  readonly enterprise: EnterpriseConfigContextValue | undefined
  readonly navigate: (path: string) => void
}

export type WebuiEnterpriseHostInput = WebuiEnterprisePageHostInput & {
  readonly selectedSessionId: () => string | null
  readonly personaPermission: () => WebuiPersonaPermission | undefined
  readonly prefsScope: () => string
}

function requestInit(request: WebuiGatewayRequest | undefined): RequestInit {
  if (!request) return {}
  return { method: request.method, body: request.body, signal: request.signal }
}

export function createWebuiEnterprisePageHost(input: WebuiEnterprisePageHostInput): WebuiEnterprisePageHost {
  const client = createGatewayClient({ baseUrl: input.baseUrl, enterprise: input.enterprise })
  return {
    config: () => input.enterprise?.state.config,
    gatewayJson: (path: string, request?: WebuiGatewayRequest) => client.json(path, requestInit(request)),
    navigate: (path) => input.navigate(path),
  }
}

export function createWebuiEnterpriseHost(input: WebuiEnterpriseHostInput): WebuiEnterpriseHost {
  return {
    ...createWebuiEnterprisePageHost(input),
    selectedSessionId: () => input.selectedSessionId(),
    personaPermission: () => input.personaPermission(),
    prefsScope: () => input.prefsScope(),
  }
}
