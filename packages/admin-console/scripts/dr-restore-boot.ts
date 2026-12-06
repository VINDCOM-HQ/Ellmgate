import { bootLogger } from "./boot-logger"

type Environment = Record<string, string | undefined>

export function restoreConfigured(environment: Environment = process.env): boolean {
  return Boolean(environment.DR_RESTORE_FILE?.trim())
}

export async function runBootRestore(environment: Environment = process.env): Promise<string> {
  if (!restoreConfigured(environment)) return "disabled"
  const { restoreFromEnvironment } = await import("../src/lib/server/disaster-recovery/restore")
  const outcome = await restoreFromEnvironment(environment)
  bootLogger.info("startup: disaster recovery restore", { outcome: outcome.status })
  return outcome.status
}
