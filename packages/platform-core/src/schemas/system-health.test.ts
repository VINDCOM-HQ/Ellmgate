import { describe, expect, test } from "bun:test"
import { SystemHealth } from "./system-health"

describe("SystemHealth", () => {
  test("liveness carries the status and nothing else", () => {
    expect(SystemHealth.Liveness.safeParse({ status: "ok" }).success).toBe(true)
    expect(SystemHealth.Liveness.safeParse({ status: "ok", version: "1.0.0" }).success).toBe(false)
    expect(SystemHealth.Liveness.safeParse({ status: "degraded" }).success).toBe(false)
  })

  test("readiness names a failing dependency but carries no reason", () => {
    expect(SystemHealth.Readiness.safeParse({ status: "ok" }).success).toBe(true)
    expect(SystemHealth.Readiness.safeParse({ status: "unavailable", dependency: "database" }).success).toBe(true)
    expect(
      SystemHealth.Readiness.safeParse({ status: "unavailable", dependency: "database", reason: "refused" }).success,
    ).toBe(false)
    expect(SystemHealth.Readiness.safeParse({ status: "unavailable" }).success).toBe(false)
  })

  test("a disconnected probe has no latency and a connected one always has one", () => {
    expect(SystemHealth.Probe.safeParse({ state: "connected", latencyMs: 4 }).success).toBe(true)
    expect(SystemHealth.Probe.safeParse({ state: "connected", latencyMs: null }).success).toBe(false)
    expect(SystemHealth.Probe.safeParse({ state: "disconnected", latencyMs: null }).success).toBe(true)
    expect(SystemHealth.Probe.safeParse({ state: "disconnected", latencyMs: 4 }).success).toBe(false)
  })

  test("diagnostics are strict", () => {
    const data = {
      database: { state: "connected", latencyMs: 2 },
      redis: { state: "disconnected", latencyMs: null },
      ssoConfigured: false,
    }
    expect(SystemHealth.DiagnosticsResponse.safeParse({ data }).success).toBe(true)
    expect(SystemHealth.DiagnosticsResponse.safeParse({ data: { ...data, entraConfigured: true } }).success).toBe(false)
  })
})
