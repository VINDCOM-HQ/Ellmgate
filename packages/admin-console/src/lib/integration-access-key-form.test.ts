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
  test("execution restrictions are opt-in and remain staged until saved", () => {
    const saved = { ...form, clientExecutionRules: [] }
    const draft = { ...saved, clientExecutionRules: [{ tool: "run", operation: "command" as const, path: "job.argv", value: "" }], allowClientDeclaredTools: false }
    expect(integrationKeyFormPayload(form, false, false).clientExecutionRules).toEqual([])
    expect(integrationKeyFormPayload(draft, true, false)).toMatchObject({
      clientExecutionRules: [{ tool: "run", operation: "command", path: "job.argv", value: "" }],
      allowClientDeclaredTools: false,
    })
    expect(integrationKeyFormPayload(saved, true, false).clientExecutionRules).toEqual([])
    expect(() => integrationKeyFormPayload({ ...draft, clientExecutionRules: "unknown" as never }, true, false)).toThrow()
  })
  test("creating with a person still binds the key to them", () => {
    const payload = integrationKeyFormPayload(form, false, false)
    expect(payload.assignedUserId).toBe("33330000-0000-4000-8000-000000000001")
  })
  test("selecting a service account uses its identity without assigning a person", () => {
    const serviceAccountId = "44440000-0000-4000-8000-000000000004"
    const selected = { ...form, assignedUserId: `service:${serviceAccountId}` }
    const created = integrationKeyFormPayload(selected, false, false)
    expect(created).toMatchObject({ serviceAccountId, assignedUserId: null })
    const edited = integrationKeyFormPayload(selected, true, false)
    expect(edited).not.toHaveProperty("serviceAccountId")
    expect(edited).not.toHaveProperty("assignedUserId")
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

  test("defaults new integrations to enabled client tools and no Gateway servers", () => {
    const payload = integrationKeyFormPayload(base, false, false)
    expect(payload.mcpServerNames).toEqual([])
    expect(payload.allowClientDeclaredTools).toBe(true)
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

test("nested mappings can be added, discarded, saved and cleared without changing the source key", () => {
  const saved = [{ tool: "multi", operation: "action" as const, path: "op", value: "run" }]
  const draft = [...saved, { tool: "worker", operation: "script" as const, path: "input.source", value: "" }]
  const payload = (clientExecutionRules: IntegrationKeyForm["clientExecutionRules"]) =>
    integrationKeyFormPayload({ ...form, clientExecutionRules }, true, false).clientExecutionRules
  expect(payload(draft)).toEqual(draft)
  expect(payload(saved)).toHaveLength(1)
  expect(payload([])).toEqual([])
  for (const change of [{ tool: "*" }, { path: "a..b" }, { path: "a.b.c.d.e.f.g" }, { value: "" }, { value: "full command" }, { unexpected: "x" }]) {
    expect(() => payload([{ ...saved[0]!, ...change }])).toThrow()
  }
  expect(() => payload([...saved, ...saved])).toThrow()
  expect(() => payload(Array.from({ length: 33 }, (_, i) => ({ ...saved[0]!, tool: "t" + i })))).toThrow()
})
