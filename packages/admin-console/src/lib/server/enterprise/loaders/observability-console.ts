import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { ObservabilityConsoleModule } from "@vindcom/platform-core/enterprise-contracts/observability-console"
import { isEnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export const OBSERVABILITY_CONSOLE_SPECIFIER = "@vindcom/admin-console-enterprise/observability"
export const OBSERVABILITY_UNAVAILABLE_MESSAGE = "Observability is temporarily unavailable."

const observabilityConsoleLoader = createCachedEnterpriseLoader<ObservabilityConsoleModule>(
  "observability-console",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/observability")
    const { createObservabilityHost } = await import("../hosts/observability-host.ts")
    return mod.createObservabilityConsole(createObservabilityHost())
  },
)

export async function loadObservabilityConsole(): Promise<ObservabilityConsoleModule> {
  return observabilityConsoleLoader.load()
}

export function isObservabilityConsoleAbsent(error: unknown): boolean {
  if (!isEnterpriseEditionRequired(error)) return false
  return error.cause === undefined || isEnterpriseModuleAbsent(error.cause, OBSERVABILITY_CONSOLE_SPECIFIER)
}

export function requiredObservabilityConsole(
  load: () => Promise<ObservabilityConsoleModule>,
): () => Promise<ObservabilityConsoleModule> {
  return async () => {
    try {
      return await load()
    } catch (error) {
      if (isObservabilityConsoleAbsent(error)) throw error
      throw new ApiError(503, OBSERVABILITY_UNAVAILABLE_MESSAGE, undefined, { cause: error })
    }
  }
}

export const requireObservabilityConsole = requiredObservabilityConsole(loadObservabilityConsole)
