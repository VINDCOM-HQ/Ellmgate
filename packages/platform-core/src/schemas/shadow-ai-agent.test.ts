import { describe, expect, it } from "bun:test"
import { ShadowAiAgent } from "./shadow-ai-agent"

const HEARTBEAT = {
  schemaVersion: 1,
  agentVersion: "1.0.0",
  platform: "win32",
  policyVersion: null,
  catalogueVersion: "2026.12.1",
  lastInventoryAt: null,
  signals: [],
}

describe("ShadowAiAgent", () => {
  it("accepts a heartbeat with only the known fields", () => {
    expect(ShadowAiAgent.Heartbeat.safeParse(HEARTBEAT).success).toBe(true)
    expect(ShadowAiAgent.Heartbeat.safeParse({ ...HEARTBEAT, hostname: "x" }).success).toBe(false)
  })

  it("refuses free text in versions and unknown signals", () => {
    expect(ShadowAiAgent.Heartbeat.safeParse({ ...HEARTBEAT, agentVersion: "1.0.0 evil" }).success).toBe(false)
    expect(ShadowAiAgent.Heartbeat.safeParse({ ...HEARTBEAT, policyVersion: "abc" }).success).toBe(false)
    expect(ShadowAiAgent.Heartbeat.safeParse({ ...HEARTBEAT, signals: ["anything"] }).success).toBe(false)
  })

  it("reads health from the last heartbeat and the signals", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z")
    expect(ShadowAiAgent.healthOf("2026-12-09T11:50:00.000Z", [], now)).toBe("healthy")
    expect(ShadowAiAgent.healthOf("2026-12-09T11:50:00.000Z", ["scan_failed"], now)).toBe("warning")
    expect(ShadowAiAgent.healthOf("2026-12-09T11:00:00.000Z", [], now)).toBe("stale")
    expect(ShadowAiAgent.healthOf("garbage", [], now)).toBe("stale")
  })

  it("refuses an inventory that lists an OS account twice or has too many accounts", () => {
    const account = { osAccount: "a".repeat(42) + "A", truncated: false, findings: [] }
    const inventory = {
      schemaVersion: 1,
      catalogueVersion: "2026.12.1",
      platform: "linux",
      scannedAt: "2026-12-09T00:00:00.000Z",
      sources: ["cli_tool"],
      accounts: [account],
    }
    expect(ShadowAiAgent.Inventory.safeParse(inventory).success).toBe(true)
    expect(ShadowAiAgent.Inventory.safeParse({ ...inventory, accounts: [account, account] }).success).toBe(false)
    expect(
      ShadowAiAgent.Inventory.safeParse({ ...inventory, accounts: [{ ...account, osAccount: "alice" }] }).success,
    ).toBe(false)
    const many = Array.from({ length: ShadowAiAgent.MAX_ACCOUNTS + 1 }, (_, index) => ({
      ...account,
      osAccount: String(index).padStart(42, "x") + "A",
    }))
    expect(ShadowAiAgent.Inventory.safeParse({ ...inventory, accounts: many }).success).toBe(false)
    expect(ShadowAiAgent.Inventory.safeParse({ ...inventory, hostname: "spoofed" }).success).toBe(false)
  })
})
