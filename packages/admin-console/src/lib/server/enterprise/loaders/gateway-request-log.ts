import type { GatewayRequestLogConsoleModule } from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const requestLogLoader = createCachedEnterpriseLoader<GatewayRequestLogConsoleModule>(
  "gateway-request-log",
  async () => {
    const mod = await import("@vindcom/gateway-request-log/console")
    return mod.gatewayRequestLogConsole
  },
)

export async function loadGatewayRequestLog(): Promise<GatewayRequestLogConsoleModule> {
  return requestLogLoader.load()
}
