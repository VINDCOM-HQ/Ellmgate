import { describe, expect, it } from "bun:test"
import { definedEnvironment, passthroughArgs, reservePorts, waitUntilHealthy } from "./e2e-local-support"

describe("reservePorts", () => {
  it("returns distinct usable ports", () => {
    const ports = reservePorts(2)
    expect(ports).toHaveLength(2)
    expect(new Set(ports).size).toBe(2)
    ports.forEach((port) => expect(port).toBeGreaterThan(0))
  })
})

describe("passthroughArgs", () => {
  it("drops the runtime and script and an optional separator", () => {
    expect(passthroughArgs(["bun", "e2e-local.ts", "--", "--grep", "x"])).toEqual(["--grep", "x"])
    expect(passthroughArgs(["bun", "e2e-local.ts", "--headed"])).toEqual(["--headed"])
  })
})

describe("definedEnvironment", () => {
  it("omits undefined values", () => {
    expect(definedEnvironment({ A: "1", B: undefined })).toEqual({ A: "1" })
  })
})

describe("waitUntilHealthy", () => {
  it("resolves once the endpoint reports ok", async () => {
    const calls = { count: 0 }
    await waitUntilHealthy({
      url: "http://engine/health",
      deadlineMs: 1000,
      intervalMs: 1,
      exitCode: () => null,
      fetcher: async () => ({ ok: ++calls.count >= 3 }),
    })
    expect(calls.count).toBe(3)
  })

  it("fails fast when the engine exits", async () => {
    await expect(
      waitUntilHealthy({
        url: "u",
        deadlineMs: 1000,
        intervalMs: 1,
        exitCode: () => 7,
        fetcher: async () => ({ ok: true }),
      }),
    ).rejects.toThrow("exited with code 7")
  })

  it("reports the last connection error on timeout", async () => {
    await expect(
      waitUntilHealthy({
        url: "http://engine/health",
        deadlineMs: 20,
        intervalMs: 5,
        exitCode: () => null,
        fetcher: async () => {
          throw new Error("ECONNREFUSED")
        },
      }),
    ).rejects.toThrow("Timed out waiting for engine health: http://engine/health (last error: ECONNREFUSED)")
  })
})
