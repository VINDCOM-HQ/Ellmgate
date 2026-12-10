import { describe, expect, it } from "bun:test"
import {
  definedEnvironment,
  passthroughArgs,
  reservePorts,
  waitUntilHealthy,
  warmSnapshotStore,
  type SnapshotStorePort,
} from "./e2e-local-support"

type PortCalls = { created: string[]; deleted: string[] }

function snapshotPort(messageId: string | undefined, checkpointId: string | undefined) {
  const calls: PortCalls = { created: [], deleted: [] }
  const port: SnapshotStorePort = {
    firstMessageId: async () => messageId,
    createCheckpoint: async (anchor) => {
      calls.created.push(anchor)
      return checkpointId
    },
    deleteCheckpoint: async (id) => {
      calls.deleted.push(id)
    },
  }
  return { calls, port }
}

describe("warmSnapshotStore", () => {
  it("captures the project once through a checkpoint on the seeded message, then removes it", async () => {
    const { calls, port } = snapshotPort("mg_seed", "cp_warm")
    expect(await warmSnapshotStore(port)).toBe(true)
    expect(calls).toEqual({ created: ["mg_seed"], deleted: ["cp_warm"] })
  })

  it("reports nothing warmed when the engine takes no snapshot of the project", async () => {
    const { calls, port } = snapshotPort("mg_seed", undefined)
    expect(await warmSnapshotStore(port)).toBe(false)
    expect(calls).toEqual({ created: ["mg_seed"], deleted: [] })
  })

  it("refuses to run without a seeded message to anchor the checkpoint", async () => {
    const { calls, port } = snapshotPort(undefined, "cp_warm")
    await expect(warmSnapshotStore(port)).rejects.toThrow("the seeded session has no message")
    expect(calls).toEqual({ created: [], deleted: [] })
  })
})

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
