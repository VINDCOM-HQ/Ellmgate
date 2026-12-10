import type { ConsoleChangeRestore } from "@vindcom/platform-core/enterprise-contracts/console-change-restore"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const consoleChangeRestoreLoader = createCachedEnterpriseLoader<ConsoleChangeRestore.Module>(
  "console-change-restore",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/console-change-restore")
    return mod.consoleChangeRestore
  },
)

export async function loadConsoleChangeRestore(): Promise<ConsoleChangeRestore.Module> {
  return consoleChangeRestoreLoader.load()
}
