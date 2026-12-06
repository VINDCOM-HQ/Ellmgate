import { SystemHealth } from "@vindcom/platform-core/schemas/system-health"

export namespace SystemDiagnosticsView {
  export const PATH = "/api/v1/system/diagnostics"

  export interface ServiceStatus {
    readonly connected: boolean
    readonly latencyMs: number
  }

  export interface Values {
    readonly ssoConfigured: boolean
    readonly db: ServiceStatus
    readonly redis: ServiceStatus
  }

  function serviceStatus(probe: SystemHealth.Probe): ServiceStatus {
    return { connected: probe.state === "connected", latencyMs: probe.latencyMs ?? 0 }
  }

  export function fromResponse(raw: unknown): Values | null {
    const parsed = SystemHealth.DiagnosticsResponse.safeParse(raw)
    if (!parsed.success) return null
    return {
      ssoConfigured: parsed.data.data.ssoConfigured,
      db: serviceStatus(parsed.data.data.database),
      redis: serviceStatus(parsed.data.data.redis),
    }
  }
}
