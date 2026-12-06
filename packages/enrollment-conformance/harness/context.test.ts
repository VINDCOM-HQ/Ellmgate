import { describe, expect, it } from "bun:test"
import { Conformance } from "./context"

const complete = {
  ENROLLMENT_CONFORMANCE: "1",
  CONFORMANCE_CONSOLE_URL: "http://127.0.0.1:5173",
  CONFORMANCE_DATABASE_ADMIN_URL: "postgres://test:test@127.0.0.1:5432/admin_console_conformance_test",
  CONFORMANCE_ENGINE_BIN: "/w/target/debug/ellmgate-engine",
  CONFORMANCE_GATEWAY_BIN: "/w/target/debug/ellmgate-gateway",
  CONFORMANCE_GATEWAY_DATABASE_URL: "postgres://gateway:pw@127.0.0.1:5432/ellmgate_gateway_conformance_test",
  CONFORMANCE_GATEWAY_REDIS_URL: "redis://127.0.0.1:6379/5",
  CONFORMANCE_GATEWAY_TO_CONSOLE_TOKEN: "g".repeat(40),
  CONFORMANCE_CONSOLE_TO_GATEWAY_TOKEN: "c".repeat(40),
  CONFORMANCE_GATEWAY_ENCRYPTION_KEY: "e".repeat(64),
  CONFORMANCE_GATEWAY_PORT: "18787",
  CONFORMANCE_PROXY_PORT: "18788",
  CONFORMANCE_FAULT_PROXY_PORT: "18789",
  CONFORMANCE_GATEWAY_METRICS_PORT: "19464",
  CONFORMANCE_WORK_DIR: "/w/conformance",
  CONFORMANCE_ARTIFACT_DIR: "/w/artifacts",
  CONFORMANCE_MACHINE_MODE: "sudo",
  CONFORMANCE_SCHEDULE: "nightly",
}

describe("Conformance.gate", () => {
  it("skips when the journey is not requested", () => {
    expect(Conformance.gate({})).toBe("skip")
  })

  it("runs when requested", () => {
    expect(Conformance.gate({ ENROLLMENT_CONFORMANCE: "1" })).toBe("run")
  })

  it("turns a silent skip into a failure when CI requires the journey", () => {
    expect(() => Conformance.gate({ CONFORMANCE_REQUIRED: "1" })).toThrow(/required/)
  })
})

describe("Conformance.config", () => {
  it("parses the CI contract and derives the run count from the schedule", () => {
    const config = Conformance.config(complete)
    expect(config.runs).toBe(30)
    expect(config.machineMode).toBe("sudo")
    expect(config.proxyUrl).toBe("http://127.0.0.1:18788")
    expect(config.faultProxyUrl).toBe("http://127.0.0.1:18789")
  })

  it("honours an explicit run count", () => {
    expect(Conformance.config({ ...complete, CONFORMANCE_RUNS: "3" }).runs).toBe(3)
  })

  it("names every missing variable without printing any value", () => {
    const failure = (() => {
      try {
        Conformance.config({ ENROLLMENT_CONFORMANCE: "1", CONFORMANCE_GATEWAY_TO_CONSOLE_TOKEN: "x".repeat(40) })
        return null
      } catch (error) {
        return String(error)
      }
    })()
    expect(failure).toContain("CONFORMANCE_CONSOLE_URL")
    expect(failure).toContain("CONFORMANCE_ENGINE_BIN")
    expect(failure).not.toContain("x".repeat(40))
  })

  it("refuses a console admin database whose name does not say test", () => {
    expect(() =>
      Conformance.config({
        ...complete,
        CONFORMANCE_DATABASE_ADMIN_URL: "postgres://t:t@127.0.0.1:5432/admin_console",
      }),
    ).toThrow(/test/)
  })

  it("refuses colliding ports", () => {
    expect(() => Conformance.config({ ...complete, CONFORMANCE_PROXY_PORT: "18787" })).toThrow(/distinct/)
  })

  it("refuses a gateway database whose name does not say test", () => {
    expect(() =>
      Conformance.config({
        ...complete,
        CONFORMANCE_GATEWAY_DATABASE_URL: "postgres://g:p@127.0.0.1:5432/ellmgate_gateway",
      }),
    ).toThrow(/test/)
  })
})
