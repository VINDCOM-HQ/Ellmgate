import { describe, expect, it, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"

let personaRows: Array<Record<string, unknown>>

mock.module("#lib/server/chat-enterprise.ts", () => ({
  enforcePersonaPermission: async () => undefined,
  resolvePersonaModel: async () => null,
}))

mock.module("#schema", () => ({
  agentPersonaTable: {
    id: "id",
    tenantId: "tenantId",
    name: "name",
    enabled: "enabled",
    mode: "mode",
    modelStrategy: "modelStrategy",
  },
  tenantTable: { id: "id", consoleAssistantPersonaName: "consoleAssistantPersonaName" },
  llmConfigTable: {
    tenantId: "tenantId",
    providerId: "providerId",
    modelId: "modelId",
    enabled: "enabled",
    allowedRoleIds: "allowedRoleIds",
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => personaRows,
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => undefined,
      }),
    }),
  }),
}))

const { assertConsoleAssistantReady, validateConsoleAssistantPersona } = await import("./assistant-persona")

describe("validateConsoleAssistantPersona", () => {
  beforeEach(() => {
    personaRows = []
  })

  it("rejects missing persona", async () => {
    const result = await validateConsoleAssistantPersona(TENANT, "missing")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("not found")
  })

  it("rejects disabled persona", async () => {
    personaRows = [{ id: "1", mode: "primary", enabled: false, modelStrategy: "fixed" }]
    const result = await validateConsoleAssistantPersona(TENANT, "helper")
    expect(result.ok).toBe(false)
  })

  it("rejects subagent persona", async () => {
    personaRows = [{ id: "1", mode: "subagent", enabled: true, modelStrategy: "fixed" }]
    const result = await validateConsoleAssistantPersona(TENANT, "helper")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("sub-agent")
  })

  it("rejects inherit model strategy", async () => {
    personaRows = [{ id: "1", mode: "primary", enabled: true, modelStrategy: "inherit" }]
    const result = await validateConsoleAssistantPersona(TENANT, "helper")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("fixed or routed")
  })

  it("rejects the user_choice model strategy", async () => {
    personaRows = [{ id: "1", mode: "all", enabled: true, modelStrategy: "user_choice" }]
    const result = await validateConsoleAssistantPersona(TENANT, "helper")
    expect(result.ok).toBe(false)
  })

  it("accepts fixed model strategy", async () => {
    personaRows = [{ id: "1", mode: "primary", enabled: true, modelStrategy: "fixed" }]
    const result = await validateConsoleAssistantPersona(TENANT, "helper")
    expect(result.ok).toBe(true)
  })

  it("accepts routed model strategy", async () => {
    personaRows = [{ id: "1", mode: "all", enabled: true, modelStrategy: "routed" }]
    const result = await validateConsoleAssistantPersona(TENANT, "helper")
    expect(result.ok).toBe(true)
  })
})

describe("assertConsoleAssistantReady", () => {
  it.each([
    ["not_configured", 503],
    ["misconfigured", 503],
    ["no_permission", 403],
    ["no_model", 503],
  ] as const)("refuses %p with its own assistant code and status %p", (reason, status) => {
    let thrown: unknown = null
    try {
      assertConsoleAssistantReady({ ready: false, reason })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toMatchObject({ status, code: `assistant_${reason}` })
    expect((thrown as Error).message).not.toContain("assistant_")
  })
})
