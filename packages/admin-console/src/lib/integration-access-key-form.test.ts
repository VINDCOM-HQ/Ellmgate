import { describe, expect, test } from "bun:test"
import { integrationKeyFormPayload, type IntegrationKeyForm } from "./integration-access-key-form"

const form: IntegrationKeyForm = {
  label: " n8n ",
  assignedUserId: "33330000-0000-4000-8000-000000000001",
  roleIds: ["33330000-0000-4000-8000-000000000002"],
  modelAccess: "selected",
  allowedModels: "azure:deployment\n azure:deployment\n",
  ipAllowlist: "192.0.2.1\n",
  expiresInHours: null,
  rateLimitRpm: 120,
}

describe("integration key form contract", () => {
  test("editing restrictions preserves the existing expiry", () => {
    const payload = integrationKeyFormPayload(form, true, false)
    expect(payload).not.toHaveProperty("expiresInHours")
    expect(payload.allowedModelIds).toEqual(["azure:deployment"])
    expect(payload.label).toBe("n8n")
  })
  test("clearing a restricted list cannot silently grant every role-visible model", () => {
    expect(() => integrationKeyFormPayload({ ...form, allowedModels: "" }, true, false)).toThrow()
    expect(integrationKeyFormPayload({ ...form, modelAccess: "all" }, true, false).allowedModelIds).toEqual([])
  })
  test("expiry removal must be explicit", () => {
    expect(integrationKeyFormPayload(form, true, true).expiresInHours).toBeNull()
    expect(integrationKeyFormPayload({ ...form, expiresInHours: 24 }, true, true).expiresInHours).toBe(24)
  })
  test("an existing key retains its assigned identity when only restrictions are edited", () => {
    const payload = integrationKeyFormPayload({ ...form, assignedUserId: "" }, true, false)
    expect(payload).not.toHaveProperty("assignedUserId")
  })
  test("creating without a person yields a service-account key rather than a validation error", () => {
    const payload = integrationKeyFormPayload({ ...form, assignedUserId: "" }, false, false)
    expect(payload.assignedUserId).toBeNull()
    expect(payload.roleIds).toEqual(form.roleIds)
  })
  test("creating with a person still binds the key to them", () => {
    const payload = integrationKeyFormPayload(form, false, false)
    expect(payload.assignedUserId).toBe("33330000-0000-4000-8000-000000000001")
  })
  test("invalid numeric limits cannot silently become unlimited", () => {
    for (const value of [NaN, Infinity, 0, -1, 1.5]) {
      expect(() => integrationKeyFormPayload({ ...form, expiresInHours: value }, true, true)).toThrow()
      expect(() => integrationKeyFormPayload({ ...form, rateLimitRpm: value }, true, false)).toThrow()
    }
  })
})

describe("mcp activation in the key form payload", () => {
  const base = {
    label: "n8n",
    assignedUserId: "11111111-1111-4111-8111-111111111111",
    roleIds: ["22222222-2222-4222-8222-222222222222"],
    modelAccess: "all" as const,
    allowedModels: "",
    ipAllowlist: "",
    expiresInHours: null,
    rateLimitRpm: null,
  }

  test("carries the selected servers and the opt-in through to the payload", () => {
    const payload = integrationKeyFormPayload(
      { ...base, mcpServerNames: ["context7", "jira"], allowClientDeclaredTools: true },
      false,
      false,
    )
    expect(payload.mcpServerNames).toEqual(["context7", "jira"])
    expect(payload.allowClientDeclaredTools).toBe(true)
  })

  test("defaults to no servers and no opt-in when the form omits them", () => {
    const payload = integrationKeyFormPayload(base, false, false)
    expect(payload.mcpServerNames).toEqual([])
    expect(payload.allowClientDeclaredTools).toBe(false)
  })

  test("drops duplicate server selections", () => {
    const payload = integrationKeyFormPayload(
      { ...base, mcpServerNames: ["context7", "context7"], allowClientDeclaredTools: false },
      false,
      false,
    )
    expect(payload.mcpServerNames).toEqual(["context7"])
  })
})

describe("canary planting in the key form payload", () => {
  const base = {
    label: "n8n",
    assignedUserId: "11111111-1111-4111-8111-111111111111",
    roleIds: ["22222222-2222-4222-8222-222222222222"],
    modelAccess: "all" as const,
    allowedModels: "",
    ipAllowlist: "",
    expiresInHours: null,
    rateLimitRpm: null,
  }

  test("sends the switch only when the licence offers canary tokens", () => {
    expect(integrationKeyFormPayload(base, false, false)).not.toHaveProperty("plantCanaryTokens")
    expect(integrationKeyFormPayload(base, true, false)).not.toHaveProperty("plantCanaryTokens")
    expect(integrationKeyFormPayload({ ...base, plantCanaryTokens: false }, true, false).plantCanaryTokens).toBe(false)
    expect(integrationKeyFormPayload({ ...base, plantCanaryTokens: true }, false, false).plantCanaryTokens).toBe(true)
  })
})
