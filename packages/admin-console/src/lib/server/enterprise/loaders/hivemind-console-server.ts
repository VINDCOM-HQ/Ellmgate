import type { HiveMindConsoleServerModule } from "@vindcom/platform-core/enterprise-contracts/hivemind-console-server"
import type { AuthContext } from "#lib/server/auth.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export type HiveMindConsoleServer = HiveMindConsoleServerModule<AuthContext>

const hiveMindConsoleServerLoader = createCachedEnterpriseLoader<HiveMindConsoleServer>(
  "hivemind-console-server",
  async () => {
    const mod = await import("@vindcom/hivemind/console-server")
    const { createHiveMindConsoleServerHost } = await import("../hosts/hivemind-host.ts")
    return mod.createHiveMindConsoleServer(createHiveMindConsoleServerHost())
  },
)

export async function loadHiveMindConsoleServer(): Promise<HiveMindConsoleServer> {
  return hiveMindConsoleServerLoader.load()
}
