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

const create = (permission: unknown, name = "writer") =>
  collection.POST({ request: request("POST", { name, prompt: "Write.", permission }) } as never)

const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/personas/${id}`), params: { id } } as never)

const writes = (op: "insert" | "update") =>
  fake.writes.filter((write) => write.op === op && write.table === "agent_persona")

describe("persona permission input on the persona routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
  })

  it("accepts all four actions as a value or per pattern and stores them", async () => {
    const permission = {
      read: "allow",
      edit: "ask_allow_session",
      bash: { "git *": "ask", "*": "deny" },
    }
    expect((await create(permission)).status).toBe(201)
    expect((writes("insert")[0]?.values as { permission: unknown }).permission).toEqual(permission)
    expect((await update(HOME_PERSONA, { permission: { webfetch: "deny" } })).status).toBe(200)
    expect((writes("update")[0]?.values as { permission: unknown }).permission).toEqual({ webfetch: "deny" })
  })

  it("refuses unknown actions, empty keys and oversized patterns on create and update", async () => {
    for (const permission of [
      { edit: "askAllowAlways" },
      { edit: "always" },
      { "": "allow" },
      { bash: { ["x".repeat(1025)]: "allow" } },
      { bash: { "*": "sometimes" } },
      { edit: 1 },
      ["allow"],
    ]) {
      expect((await create(permission)).status).toBe(400)
      expect((await update(HOME_PERSONA, { permission })).status).toBe(400)
    }
    expect(writes("insert")).toEqual([])
    expect(writes("update")).toEqual([])
  })

  it("returns 401 unauthenticated and 403 without the admin role", async () => {
    access.signOut()
    expect((await create({})).status).toBe(401)
    expect((await update(HOME_PERSONA, { permission: {} })).status).toBe(401)
    access.signIn(principal())
    expect((await create({})).status).toBe(403)
    expect((await update(HOME_PERSONA, { permission: {} })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires the CSRF token for state changes", () => {
    expect(requiresCsrfCheck("/api/v1/personas", "POST")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/personas/${HOME_PERSONA}`, "PATCH")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/personas/${HOME_PERSONA}`, "DELETE")).toBe(true)
  })

  it("cannot change another tenant's persona permissions (IDOR)", async () => {
    const response = await update(FOREIGN_PERSONA, { permission: { "*": "allow" } })
    expect(response.status).toBe(404)
    expect(writes("update")).toEqual([])
    await update(HOME_PERSONA, { permission: { "*": "ask" } })
    expect(equalityFilters(writes("update")[0]?.condition)).toContainEqual({ key: "tenantId", value: HOME_TENANT_ID })
    expect((await create({}, "outsider")).status).toBe(201)
    expect((writes("insert")[0]?.values as { tenantId: string }).tenantId).toBe(HOME_TENANT_ID)
  })
})
