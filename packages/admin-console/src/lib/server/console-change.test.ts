import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import type { AuthContext } from "./auth"

type AuditCall = {
  status: number
  options: { id?: string; details?: Record<string, unknown>; resource?: string; action?: string }
}

const state: {
  licensed: boolean
  module: ConsoleChangeHistory.Module | null
  calls: AuditCall[]
  recorded: ConsoleChangeHistory.Recorded[]
  failRecord: boolean
} = { licensed: false, module: null, calls: [], recorded: [], failRecord: false }

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: AuditCall["options"]) => {
    state.calls.push({ status, options })
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: {} }),
  hasLicenseFeature: () => state.licensed,
}))

mock.module("#lib/server/enterprise/loaders/console-change-history.ts", () => ({
  loadOptionalConsoleChangeHistory: async () => state.module,
}))

const { recordConsoleChange, recordAuditEntryChange } = await import("./console-change")

const AUTH = {
  tenantId: "a1000000-0000-4000-8000-000000000001",
  userId: "u",
  email: "admin@example.com",
} as AuthContext

function request(method: string, path = "/api/v1/models/b2000000-0000-4000-8000-000000000002"): Request {
  return new Request(`https://console.test${path}`, { method })
}

const fakeModule: ConsoleChangeHistory.Module = {
  digest: async () => "d".repeat(64),
  record: async (recorded) => {
    if (state.failRecord) throw new Error("db down")
    state.recorded.push(recorded)
  },
  history: async () => ({ versions: [], headId: null }),
  version: async () => null,
  headId: async () => null,
  planRestore: async () => {
    throw new Error("unused")
  },
}

beforeEach(() => {
  state.licensed = false
  state.module = null
  state.calls = []
  state.recorded = []
  state.failRecord = false
})

describe("recordConsoleChange in Community", () => {
  it("records the changed field names and never the values", async () => {
    await recordConsoleChange(AUTH, request("PATCH"), 200, {
      before: { enabled: true, apiKeyEnc: "old", modelId: "a" },
      after: { enabled: false, apiKeyEnc: "new", modelId: "a" },
    })
    const [call] = state.calls
    expect(call?.status).toBe(200)
    expect(call?.options.id).toBeUndefined()
    expect(call?.options.resource).toBe("models")
    expect(call?.options.action).toBe("update")
    expect(call?.options.details?.change).toEqual({ v: 1, fields: ["enabled", "apiKey"], masked: ["apiKey"] })
    expect(JSON.stringify(call?.options.details)).not.toContain("old")
    expect(JSON.stringify(call?.options.details)).not.toContain("false")
  })

  it("strips legacy before, after and changed values from the row", async () => {
    await recordAuditEntryChange(AUTH, request("PUT", "/api/v1/advisor-config"), 200, {
      resource: "advisor_config",
      details: {
        before: { sensitivity: "low" },
        after: { sensitivity: "high" },
        changed: ["sensitivity"],
        section: "advisor",
      },
    })
    expect(state.calls[0]?.options.details).toEqual({
      section: "advisor",
      change: { v: 1, fields: ["sensitivity"], masked: [] },
    })
  })

  it("passes reads straight to the audit log", async () => {
    await recordAuditEntryChange(AUTH, request("GET"), 200, { forceLog: true, action: "read" })
    expect(state.calls[0]?.options).toEqual({ forceLog: true, action: "read" })
  })

  it("strips before and after values from a read that carries them", async () => {
    await recordAuditEntryChange(AUTH, request("GET"), 200, {
      forceLog: true,
      action: "read",
      details: { before: { apiKey: "sk-1" }, after: { apiKey: "sk-2" }, changed: ["apiKey"], count: 2 },
    })
    expect(state.calls[0]?.options).toEqual({ forceLog: true, action: "read", details: { count: 2 } })
  })

  it("keeps values out when the licence is present but the Enterprise module is absent", async () => {
    state.licensed = true
    await recordConsoleChange(AUTH, request("POST", "/api/v1/models"), 201, { before: null, after: { enabled: true } })
    expect(state.calls[0]?.options.id).toBeUndefined()
    expect(state.recorded).toEqual([])
  })
})

describe("recordConsoleChange in Enterprise", () => {
  it("binds masked values to the signed row by digest and audit id", async () => {
    state.licensed = true
    state.module = fakeModule
    await recordConsoleChange(AUTH, request("PATCH"), 200, {
      before: { enabled: true, providerConfigEnc: "old" },
      after: { enabled: false, providerConfigEnc: "new" },
    })
    const [call] = state.calls
    const [stored] = state.recorded
    expect(call?.options.id).toBe(stored?.auditId)
    expect(call?.options.details?.change).toEqual({
      v: 1,
      fields: ["enabled", "providerConfig"],
      masked: ["providerConfig"],
      valuesDigest: "d".repeat(64),
    })
    expect(stored?.before).toEqual({ enabled: true, providerConfig: "[MASKED]" })
    expect(stored?.after).toEqual({ enabled: false, providerConfig: "[MASKED]" })
    expect(stored?.resourceKey).toBe("b2000000-0000-4000-8000-000000000002")
  })

  it("keeps the audit row when the values cannot be stored", async () => {
    state.licensed = true
    state.module = fakeModule
    state.failRecord = true
    await recordConsoleChange(AUTH, request("DELETE"), 204, { before: { enabled: true }, after: null })
    expect(state.calls).toHaveLength(1)
    expect(state.calls[0]?.options.action).toBe("delete")
  })
})
