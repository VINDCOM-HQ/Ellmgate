import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import type { ValidateHiveMindConsoleEnv } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"

export type HiveMindConsoleEnvModule = {
  readonly validateHiveMindConsoleEnv: ValidateHiveMindConsoleEnv
}

export type HiveMindConsoleEnvImporter = () => Promise<HiveMindConsoleEnvModule>

export const HIVEMIND_CONSOLE_SPECIFIER = "@vindcom/hivemind/console"

const importInstalledModule: HiveMindConsoleEnvImporter = () => import("@vindcom/hivemind/console")

async function installedModule(importer: HiveMindConsoleEnvImporter): Promise<HiveMindConsoleEnvModule | null> {
  try {
    return await importer()
  } catch (error) {
    if (isEnterpriseModuleAbsent(error, HIVEMIND_CONSOLE_SPECIFIER)) return null
    throw error
  }
}

export async function assertHiveMindConsoleEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  importer: HiveMindConsoleEnvImporter = importInstalledModule,
): Promise<void> {
  const mod = await installedModule(importer)
  if (mod === null) return
  mod.validateHiveMindConsoleEnv(env)
}
