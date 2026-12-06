import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { resolveGatewayUrl } from "@/api/gateway-url"
import { getGatewayUrl } from "@/config/gateway-url"
import { createAuthenticatedFetch } from "@/utils/authenticated-fetch"
import type { ClientEvents } from "@/utils/client-events"

export const CLIENT_EVENTS_PATH = "/api/v1/client-events"
export const CLIENT_EVENTS_TIMEOUT_MS = 10_000

export function createClientEventsSenderWith(fetchImpl: typeof fetch, gatewayUrl: () => string): ClientEvents.Sender {
  return async (body) => {
    const response = await fetchImpl(resolveGatewayUrl(gatewayUrl(), CLIENT_EVENTS_PATH), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CLIENT_EVENTS_TIMEOUT_MS),
    })
    await response.body?.cancel().catch(() => undefined)
  }
}

export function createClientEventsSender(enterprise: EnterpriseConfigContextValue): ClientEvents.Sender {
  return createClientEventsSenderWith(createAuthenticatedFetch(enterprise), getGatewayUrl)
}
