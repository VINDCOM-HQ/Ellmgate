import { describe, expect, it, mock } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import type {
  OperationalTelemetryConsoleModule,
  OtlpExportHealth,
} from "@vindcom/platform-core/enterprise-contracts/operational-telemetry"
import {
  OTLP_EXPORT_NOT_CONFIGURED,
  OTLP_EXPORT_UNAVAILABLE,
  OTLP_EXPORT_UNAVAILABLE_WARNING,
  createOtlpExportFacade,
} from "./otlp-export"

const span = { traceId: "1".repeat(32), spanId: "2".repeat(16), startTime: new Date("2026-10-01T00:00:00Z") }

function installed(health: OtlpExportHealth) {
  const enqueueSpans = mock((_spans: readonly unknown[]) => {})
  const telemetry = {
    otlp: { enqueueSpans, health: () => health },
    logs: { ingestAgentLogs: async () => 0, ingestGatewayLogs: async () => 0 },
  } satisfies OperationalTelemetryConsoleModule
  return { telemetry, enqueueSpans }
}

describe("Community OTLP export facade", () => {
  it("reports not configured and exports nothing when the Enterprise module is absent", async () => {
    const facade = createOtlpExportFacade(async () => null)
    await facade.enqueue([span])
    expect(await facade.health()).toEqual({ configured: false, configurationFailures: 0 })
    expect(OTLP_EXPORT_NOT_CONFIGURED).toEqual({ configured: false, configurationFailures: 0 })
  })

  it("keeps the health shape and drops spans when the Enterprise module is broken", async () => {
    const facade = createOtlpExportFacade(async () => {
      throw new Error("broken")
    })
    await facade.enqueue([span])
    expect(await facade.health()).toEqual(OTLP_EXPORT_UNAVAILABLE)
    expect(Object.keys(await facade.health()).sort()).toEqual(["configurationFailures", "configured"])
  })

  it("warns once, with only the error name, when a broken module drops spans", async () => {
    const warnings: Array<{ message: string; meta: Record<string, unknown> }> = []
    const facade = createOtlpExportFacade(
      async () => {
        throw new TypeError(
          `connection to ${credentialUrl({ scheme: "https", user: "user", password: "secret", host: "collector" })} failed`,
        )
      },
      (message, meta) => warnings.push({ message, meta }),
    )
    await facade.enqueue([span])
    await facade.enqueue([span])
    expect(warnings).toEqual([{ message: OTLP_EXPORT_UNAVAILABLE_WARNING, meta: { errorName: "TypeError" } }])
    expect(JSON.stringify(warnings)).not.toContain("secret")
  })

  it("does not warn when the Enterprise module is simply absent", async () => {
    const warnings: string[] = []
    const facade = createOtlpExportFacade(
      async () => null,
      (message) => warnings.push(message),
    )
    await facade.enqueue([span])
    expect(warnings).toEqual([])
  })

  it("hands spans to the installed exporter and reports its health", async () => {
    const health = { configured: true, configurationFailures: 0, queued: 1, failures: 0, dropped: 0 }
    const { telemetry, enqueueSpans } = installed(health)
    const facade = createOtlpExportFacade(async () => telemetry)
    await facade.enqueue([span])
    expect(enqueueSpans).toHaveBeenCalledWith([span])
    expect(await facade.health()).toEqual(health)
  })

  it("does not load the module for an empty batch", async () => {
    const load = mock(async () => null)
    await createOtlpExportFacade(load).enqueue([])
    expect(load).not.toHaveBeenCalled()
  })
})
