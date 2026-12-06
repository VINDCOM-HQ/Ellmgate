import type { ShadowAiConsoleModule } from "@vindcom/platform-core/enterprise-contracts/shadow-ai"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const shadowAiLoader = createCachedEnterpriseLoader<ShadowAiConsoleModule>("shadow-ai", async () => {
  const mod = await import("@vindcom/admin-console-enterprise/shadow-ai")
  return mod.shadowAiConsole
})

export async function loadShadowAi(): Promise<ShadowAiConsoleModule> {
  return shadowAiLoader.load()
}
