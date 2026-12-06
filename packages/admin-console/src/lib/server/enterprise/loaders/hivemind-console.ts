import type { HiveMindConsoleModule } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const hiveMindConsoleLoader = createCachedEnterpriseLoader<HiveMindConsoleModule>("hivemind-console", async () => {
  const mod = await import("@vindcom/hivemind/console")
  const { createHiveMindConsoleHost } = await import("../hosts/hivemind-host.ts")
  return mod.createHiveMindConsole(createHiveMindConsoleHost())
})

export async function loadHiveMindConsole(): Promise<HiveMindConsoleModule> {
  return hiveMindConsoleLoader.load()
}
