import type { CategoryPack, SafetyNet } from "@ellmgate-ai/web-categories/node"
import type { WebThreatFeedsConsoleFactory } from "@vindcom/platform-core/enterprise-contracts/web-threat-feeds"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export type WebThreatFeedsFactory = WebThreatFeedsConsoleFactory<SafetyNet, CategoryPack>

const threatFeedsLoader = createCachedEnterpriseLoader<WebThreatFeedsFactory>("web-threat-feeds", async () => {
  const mod = await import("@vindcom/admin-console-enterprise/web-threat-feeds")
  return mod.createWebThreatFeedsConsole
})

export async function loadWebThreatFeedsFactory(): Promise<WebThreatFeedsFactory> {
  return threatFeedsLoader.load()
}
