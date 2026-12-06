import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { OperationalTelemetryConsoleModule } from "@vindcom/platform-core/enterprise-contracts/operational-telemetry"
import { EnterpriseEditionRequired, isEnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export const OPERATIONAL_TELEMETRY_SPECIFIER = "@vindcom/admin-console-enterprise/operational-telemetry"
export const OPERATIONAL_TELEMETRY_UNAVAILABLE_MESSAGE = "Operational telemetry export is temporarily unavailable."

const operationalTelemetryLoader = createCachedEnterpriseLoader<OperationalTelemetryConsoleModule>(
  "operational-telemetry",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/operational-telemetry")
    return mod.operationalTelemetryConsole
  },
)

export async function loadOperationalTelemetry(): Promise<OperationalTelemetryConsoleModule> {
  return operationalTelemetryLoader.load()
}

function moduleAbsent(error: unknown): boolean {
  if (!isEnterpriseEditionRequired(error)) return false
  return error.cause === undefined || isEnterpriseModuleAbsent(error.cause, OPERATIONAL_TELEMETRY_SPECIFIER)
}

export function optionalOperationalTelemetry(
  load: () => Promise<OperationalTelemetryConsoleModule>,
): () => Promise<OperationalTelemetryConsoleModule | null> {
  return async () => {
    try {
      return await load()
    } catch (error) {
      if (moduleAbsent(error)) return null
      throw new ApiError(503, OPERATIONAL_TELEMETRY_UNAVAILABLE_MESSAGE, undefined, { cause: error })
    }
  }
}

export function requiredOperationalTelemetry(
  loadOptional: () => Promise<OperationalTelemetryConsoleModule | null>,
): () => Promise<OperationalTelemetryConsoleModule> {
  return async () => {
    const telemetry = await loadOptional()
    if (!telemetry) throw new EnterpriseEditionRequired()
    return telemetry
  }
}

export const loadOptionalOperationalTelemetry = optionalOperationalTelemetry(loadOperationalTelemetry)

export const requireOperationalTelemetry = requiredOperationalTelemetry(loadOptionalOperationalTelemetry)
