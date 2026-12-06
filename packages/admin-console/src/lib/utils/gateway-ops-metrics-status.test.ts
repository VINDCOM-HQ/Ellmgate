import { describe, expect, it } from "bun:test"
import {
  GATEWAY_OPS_METRICS_STATUS_POSTURE,
  assertGatewayOpsMetricsStatusNoLeak,
  buildGatewayOpsMetricsStatus,
} from "./gateway-ops-metrics-status"
import { GATEWAY_OPS_DANGEROUS_FIXTURE, assertGatewayOpsRenderedTextNoLeak } from "./gateway-ops-display"

describe("gateway-ops-metrics-status", () => {
  it("builds safe aggregate-only metrics status with presence labelling", () => {
    const status = buildGatewayOpsMetricsStatus({
      status: "ok",
      summary: {
        completenessFlags: ["aggregate_only"],
        requests: { presence: "present", value: 10 },
        successfulRequests: { presence: "present", value: 8 },
        failedRequests: { presence: "zero", value: 0 },
        deniedRequests: { presence: "unavailable" },
        unknownOutcomeRequests: { presence: "unknown" },
        totalTokens: { presence: "present", value: 1000 },
        estimatedCostMicroCents: { presence: "present", value: 2500 },
        latencyMsAverage: { presence: "present", value: 40 },
        latencyMsP50: { presence: "omitted" },
        latencyMsP95: { presence: "redacted" },
        failoverUsedCount: { presence: "zero", value: 0 },
        cacheHitCount: { presence: "unavailable" },
      },
    })

    expect(status.source).toBe("request_log_aggregates")
    expect(status.available).toBe(true)
    expect(status.posture).toEqual(GATEWAY_OPS_METRICS_STATUS_POSTURE)
    expect(status.posture.durableMetricsRuntimeImplemented).toBe(false)
    expect(status.posture.aggregateMetricsStatusPresentationImplemented).toBe(true)
    expect(status.posture.prometheusProductMetricsImplemented).toBe(false)
    expect(status.readiness.failoverShown).toBe(true)
    expect(status.readiness.cacheShown).toBe(false)
    expect(status.estimatedFieldCount).toBe(1)
    expect(status.fields.find((f) => f.key === "estimatedCostMicroCents")?.estimated).toBe(true)
    expect(status.fields.find((f) => f.key === "requests")?.displayValue).toBe("10")
    expect(status.fields.find((f) => f.key === "deniedRequests")?.displayValue).toBe("Unavailable")
    expect(status.notes.prometheusStub).toContain("empty Prometheus stub")
    expect(status.notes.durableRuntimeOpen).toContain("remain open")
    expect(() => assertGatewayOpsMetricsStatusNoLeak(status)).not.toThrow()
  })

  it("returns unavailable metrics status for soft aggregates without inventing counts", () => {
    for (const softStatus of ["empty", "denied_or_invalid_scope", "unavailable", "failed_soft"] as const) {
      const status = buildGatewayOpsMetricsStatus({ status: softStatus })
      expect(status.available).toBe(false)
      expect(status.availableFieldCount).toBe(0)
      expect(status.fields.every((field) => field.displayValue === "Unavailable")).toBe(true)
      expect(status.readiness.failoverShown).toBe(false)
      expect(() => assertGatewayOpsMetricsStatusNoLeak(status)).not.toThrow()
    }
  })

  it("proves dangerous fixtures cannot appear in metrics status payloads", () => {
    const status = buildGatewayOpsMetricsStatus({
      status: "ok",
      summary: {
        completenessFlags: [],
        requests: { presence: "present", value: 1 },
      },
    })
    expect(() => assertGatewayOpsMetricsStatusNoLeak(status)).not.toThrow()
    expect(() =>
      assertGatewayOpsRenderedTextNoLeak(
        `${JSON.stringify(status)}\n${GATEWAY_OPS_DANGEROUS_FIXTURE.prompt}\n${GATEWAY_OPS_DANGEROUS_FIXTURE.providerSecret}`,
      ),
    ).toThrow()
  })
})
