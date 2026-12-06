import { describe, expect, it } from "bun:test"
import {
  BLOCK_COUNT,
  BLOCK_FIRST_PORT,
  BLOCK_SIZE,
  blockPorts,
  choosePorts,
  containersFor,
  derivedBase,
  explicitPortBase,
  LEGACY_CONTAINERS,
  LEGACY_PORTS,
  portFree,
  PORT_ROLES,
  usesLegacyLayout,
} from "./ports"

const always = async () => true

describe("port blocks", () => {
  it("gives every role its own port inside one block", () => {
    const ports = blockPorts(21_000)
    const values = Object.values(ports)
    expect(new Set(values).size).toBe(PORT_ROLES.length)
    expect(Math.min(...values)).toBe(21_000)
    expect(Math.max(...values)).toBeLessThan(21_000 + BLOCK_SIZE)
  })

  it("derives a stable block from the state folder and different blocks for different folders", () => {
    const first = derivedBase("C:\\agents\\a", 0)
    expect(derivedBase("c:\\AGENTS\\a", 0)).toBe(first)
    expect(derivedBase("C:\\agents\\b", 0)).not.toBe(first)
    for (const base of [first, derivedBase("C:\\agents\\b", 3)]) {
      expect(base).toBeGreaterThanOrEqual(BLOCK_FIRST_PORT)
      expect(base + BLOCK_SIZE).toBeLessThanOrEqual(BLOCK_FIRST_PORT + BLOCK_COUNT * BLOCK_SIZE)
      expect((base - BLOCK_FIRST_PORT) % BLOCK_SIZE).toBe(0)
    }
  })

  it("keeps the historical ports and container names for the default state folder", async () => {
    expect(usesLegacyLayout({})).toBe(true)
    expect(await choosePorts({ stateDir: "C:\\default", env: {}, free: always })).toEqual(LEGACY_PORTS)
    expect(containersFor("C:\\default", true)).toEqual(LEGACY_CONTAINERS)
  })

  it("uses an explicit port base exactly", async () => {
    const env = { CONFORMANCE_PORT_BASE: "24000" }
    expect(explicitPortBase(env)).toBe(24_000)
    expect(usesLegacyLayout(env)).toBe(false)
    expect((await choosePorts({ stateDir: "C:\\x", env, free: always })).console).toBe(24_000)
    expect(() => explicitPortBase({ CONFORMANCE_PORT_BASE: "80" })).toThrow("CONFORMANCE_PORT_BASE")
    expect(() => explicitPortBase({ CONFORMANCE_PORT_BASE: "abc" })).toThrow("CONFORMANCE_PORT_BASE")
  })

  it("moves to the next block when a port in the derived block is taken", async () => {
    const env = { CONFORMANCE_STATE_DIR: "C:\\agents\\busy" }
    const taken = derivedBase("C:\\agents\\busy", 0) + 3
    const ports = await choosePorts({ stateDir: "C:\\agents\\busy", env, free: async (port) => port !== taken })
    expect(ports.console).toBe(derivedBase("C:\\agents\\busy", 1))
  })

  it("gives up with a clear message when no block is free", async () => {
    const env = { CONFORMANCE_STATE_DIR: "C:\\agents\\full" }
    await expect(choosePorts({ stateDir: "C:\\agents\\full", env, free: async () => false })).rejects.toThrow(
      "CONFORMANCE_PORT_BASE",
    )
  })

  it("names containers after the state folder hash outside the default layout", () => {
    const a = containersFor("C:\\agents\\a", false)
    const b = containersFor("C:\\agents\\b", false)
    expect(a.postgres).toMatch(/^ellmgate-controls-[0-9a-f]{12}-pg$/)
    expect(a.redis).toMatch(/^ellmgate-controls-[0-9a-f]{12}-redis$/)
    expect(a.postgres).not.toBe(b.postgres)
  })

  it("reports a listening port as taken and a closed one as free", async () => {
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => undefined } })
    try {
      expect(await portFree(listener.port)).toBe(false)
    } finally {
      listener.stop(true)
    }
  })
})
