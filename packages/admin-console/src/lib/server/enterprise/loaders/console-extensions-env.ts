import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import type { ValidateConsoleExtensionsEnv } from "@vindcom/platform-core/enterprise-contracts/console-extensions"

export type ConsoleExtensionsEnvModule = {
  readonly validateConsoleExtensionsEnv: ValidateConsoleExtensionsEnv
}

export type ConsoleExtensionsEnvImporter = () => Promise<ConsoleExtensionsEnvModule>

export const CONSOLE_EXTENSIONS_SPECIFIER = "@vindcom/admin-console-enterprise/console-extensions"

const importInstalledModule: ConsoleExtensionsEnvImporter = () =>
  import("@vindcom/admin-console-enterprise/console-extensions")

async function installedModule(importer: ConsoleExtensionsEnvImporter): Promise<ConsoleExtensionsEnvModule | null> {
  try {
    return await importer()
  } catch (error) {
    if (isEnterpriseModuleAbsent(error, CONSOLE_EXTENSIONS_SPECIFIER)) return null
    throw error
  }
}

export async function assertConsoleExtensionsEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  importer: ConsoleExtensionsEnvImporter = importInstalledModule,
): Promise<void> {
  const mod = await installedModule(importer)
  if (mod === null) return
  await mod.validateConsoleExtensionsEnv(env)
}
