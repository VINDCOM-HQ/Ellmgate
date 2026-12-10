import type { ConsoleExtensionsModule } from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { isEnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const consoleExtensionsLoader = createCachedEnterpriseLoader<ConsoleExtensionsModule>(
  "console-extensions",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/console-extensions")
    const { createConsoleExtensionsHost } = await import("../hosts/console-extensions-host.ts")
    return mod.createConsoleExtensions(createConsoleExtensionsHost())
  },
)

export async function loadConsoleExtensions(): Promise<ConsoleExtensionsModule> {
  return consoleExtensionsLoader.load()
}

export async function loadOptionalConsoleExtensions(): Promise<ConsoleExtensionsModule | null> {
  try {
    return await loadConsoleExtensions()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}
