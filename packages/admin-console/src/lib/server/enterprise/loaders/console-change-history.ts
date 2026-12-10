import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"
import { isEnterpriseEditionRequired } from "../errors.ts"

const consoleChangeHistoryLoader = createCachedEnterpriseLoader<ConsoleChangeHistory.Module>(
  "console-change-history",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/console-change-history")
    return mod.consoleChangeHistory
  },
)

export async function loadConsoleChangeHistory(): Promise<ConsoleChangeHistory.Module> {
  return consoleChangeHistoryLoader.load()
}

export async function loadOptionalConsoleChangeHistory(): Promise<ConsoleChangeHistory.Module | null> {
  try {
    return await consoleChangeHistoryLoader.load()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}
