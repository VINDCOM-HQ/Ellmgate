import type {
  OperationalTelemetryConsoleModule,
  OtlpExportHealth,
  OtlpExportSpan,
} from "@vindcom/platform-core/enterprise-contracts/operational-telemetry"
import { errorNameOf } from "#lib/server/enterprise/errors.ts"
import { loadOptionalOperationalTelemetry } from "#lib/server/enterprise/loaders/operational-telemetry.ts"
import { logger } from "#lib/server/server-logger.ts"

export type ExportSpan = OtlpExportSpan

type OptionalTelemetryLoader = () => Promise<OperationalTelemetryConsoleModule | null>

export type OtlpExportWarn = (message: string, meta: Record<string, unknown>) => void

export const OTLP_EXPORT_UNAVAILABLE_WARNING =
  "OTLP span export skipped: the Enterprise telemetry module failed to load"

export const OTLP_EXPORT_NOT_CONFIGURED: OtlpExportHealth = Object.freeze({
  configured: false,
  configurationFailures: 0,
})

export const OTLP_EXPORT_UNAVAILABLE: OtlpExportHealth = Object.freeze({ configured: false, configurationFailures: 1 })

function onceWarning(warn: OtlpExportWarn): (error: unknown) => void {
  let warned = false
  return (error) => {
    if (warned) return
    warned = true
    warn(OTLP_EXPORT_UNAVAILABLE_WARNING, { errorName: errorNameOf(error) })
  }
}

async function optionalTelemetry(
  load: OptionalTelemetryLoader,
  reportFailure: (error: unknown) => void,
): Promise<OperationalTelemetryConsoleModule | null> {
  try {
    return await load()
  } catch (error) {
    reportFailure(error)
    return null
  }
}

export function createOtlpExportFacade(
  load: OptionalTelemetryLoader,
  warn: OtlpExportWarn = (message, meta) => logger.warn(message, meta),
) {
  const reportFailure = onceWarning(warn)
  return {
    async enqueue(spans: readonly ExportSpan[]): Promise<void> {
      if (spans.length === 0) return
      const telemetry = await optionalTelemetry(load, reportFailure)
      telemetry?.otlp.enqueueSpans(spans)
    },
    async health(): Promise<OtlpExportHealth> {
      try {
        const telemetry = await load()
        return telemetry ? telemetry.otlp.health() : OTLP_EXPORT_NOT_CONFIGURED
      } catch {
        return OTLP_EXPORT_UNAVAILABLE
      }
    },
  }
}

const facade = createOtlpExportFacade(loadOptionalOperationalTelemetry)

export async function enqueueOtlpSpans(spans: readonly ExportSpan[]): Promise<void> {
  await facade.enqueue(spans)
}

export async function otlpExportHealth(): Promise<OtlpExportHealth> {
  return facade.health()
}
