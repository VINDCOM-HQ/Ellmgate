import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  equalityFilters,
  principal,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const HOME_PERSONA = "e1000000-0000-4000-8000-000000000011"
const FOREIGN_PERSONA = "e9000000-0000-4000-8000-000000000019"

const persona = (id: string, tenantId: string, name: string) => ({
  id,
  tenantId,
  name,
  mode: "primary",
  prompt: "Help.",
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  enabled: true,
})

const fake = createFakeDb({
  agent_persona: [
    persona(HOME_PERSONA, HOME_TENANT_ID, "reviewer"),
    persona(FOREIGN_PERSONA, FOREIGN_TENANT_ID, "outsider"),
  ],
})

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => {} }))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))
mock.module("#lib/server/assistant-persona.ts", () => ({ clearConsoleAssistantPersonaIfMatches: async () => {} }))
mock.module("#lib/server/persona-default-guard.ts", () => ({ PersonaDefaultGuard: { assertAllowed: async () => {} } }))

const collection = await import("./+server")
const single = await import("./[id]/+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

const request = (method: string, body: unknown, path = "/api/v1/personas") =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

const create = (body: Record<string, unknown>) =>
  collection.POST({ request: request("POST", { name: "router", prompt: "Route.", ...body }) } as never)

const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/personas/${id}`), params: { id } } as never)

const writes = (op: "insert" | "update") =>
  fake.writes.filter((write) => write.op === op && write.table === "agent_persona")

const MODEL = { providerId: "anthropic", modelId: "claude-sonnet" }
const RULE = {
  conditions: [{ type: "message_length", operator: "gt", value: 4000 }],
  model: { providerId: "openai", modelId: "gpt-5" },
  priority: 1,
}

describe("persona model references on the persona routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
  })

  it("stores a fixed model and routing rules as provider and model id pairs", async () => {
    expect((await create({ modelStrategy: "fixed", model: MODEL })).status).toBe(201)
    expect((writes("insert")[0]?.values as { model: unknown }).model).toEqual(MODEL)
    expect((await update(HOME_PERSONA, { modelStrategy: "routed", routingRules: [RULE] })).status).toBe(200)
    expect((writes("update")[0]?.values as { routingRules: unknown }).routingRules).toEqual([RULE])
    expect((await update(HOME_PERSONA, { modelStrategy: "user_choice" })).status).toBe(200)
  })

  it("refuses model strings, kebab-case values and unknown fields", async () => {
    for (const body of [
      { modelStrategy: "fixed", model: "anthropic/claude-sonnet" },
      { modelStrategy: "user-choice" },
      { modelStrategy: "fixed", model: { ...MODEL, extra: true } },
      { modelStrategy: "fixed", model: { providerId: "", modelId: "x" } },
      { modelStrategy: "routed", routingRules: [{ ...RULE, model: "openai/gpt-5" }] },
      {
        modelStrategy: "routed",
        routingRules: [{ ...RULE, conditions: [{ type: "message-length", operator: "gt", value: 1 }] }],
      },
      { modelStrategy: "routed", routingRules: [{ ...RULE, extra: 1 }] },
      { modelOptions: {} },
    ]) {
      const created = await create(body)
      expect(created.status).toBe(400)
      expect(((await created.json()) as { error: { code: string } }).error.code).toBe("invalid_request")
      expect((await update(HOME_PERSONA, body)).status).toBe(400)
    }
    expect(writes("insert")).toEqual([])
    expect(writes("update")).toEqual([])
  })

  it("requires a model for a fixed strategy and a rule for a routed one", async () => {
    expect((await create({ modelStrategy: "fixed" })).status).toBe(400)
    expect((await create({ modelStrategy: "routed" })).status).toBe(400)
    expect((await update(HOME_PERSONA, { modelStrategy: "fixed", model: null })).status).toBe(400)
  })

  it("returns 401 unauthenticated and 403 without the admin role", async () => {
    access.signOut()
    expect((await create({ modelStrategy: "fixed", model: MODEL })).status).toBe(401)
    access.signIn(principal())
    expect((await update(HOME_PERSONA, { model: MODEL })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires the CSRF token for state changes", () => {
    expect(requiresCsrfCheck("/api/v1/personas", "POST")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/personas/${HOME_PERSONA}`, "PATCH")).toBe(true)
  })

  it("cannot set another tenant's persona model (IDOR)", async () => {
    expect((await update(FOREIGN_PERSONA, { modelStrategy: "fixed", model: MODEL })).status).toBe(404)
    expect(writes("update")).toEqual([])
    await update(HOME_PERSONA, { modelStrategy: "fixed", model: MODEL })
    expect(equalityFilters(writes("update")[0]?.condition)).toContainEqual({ key: "tenantId", value: HOME_TENANT_ID })
  })
})
