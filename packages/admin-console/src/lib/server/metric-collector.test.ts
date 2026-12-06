import { describe, it, expect } from "bun:test"
import { buildGatewayChatMetricSamples, isGatewayChatErrorOutcome } from "./metric-collector"

describe("buildGatewayChatMetricSamples", () => {
  it("records total for success outcome only", () => {
    const samples = buildGatewayChatMetricSamples("tenant-1", "success")
    expect(samples).toHaveLength(1)
    expect(samples[0]?.metricName).toBe("gateway_chat_total")
  })

  it("records total and error for error outcome", () => {
    const samples = buildGatewayChatMetricSamples("tenant-1", "error")
    expect(samples).toHaveLength(2)
    expect(samples[1]?.metricName).toBe("gateway_chat_errors_total")
    expect(samples[1]?.labels).toEqual({ error: "error" })
  })

  it.each(["cancelled", "policy_denied", "quota_exceeded"])("does not count %s as an error", (outcome) => {
    expect(isGatewayChatErrorOutcome(outcome)).toBe(false)
    const samples = buildGatewayChatMetricSamples("tenant-1", outcome)
    expect(samples.map((sample) => sample.metricName)).toEqual(["gateway_chat_total"])
  })
})
