import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLicense from "#lib/server/license-features.ts"

const PATH = "/api/v1/personas"
const licence = { licensed: true, tier: "community" }
const persona = (n: number, name: string, tenantId = HOME_TENANT_ID) => ({
  id: `22222222-0000-4000-8000-00000000000${n}`,
  tenantId,
  name,
  mode: "subagent",
  prompt: "Help.",
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  enabled: true,
  createdAt: new Date(`2026-01-0${n}T00:00:00Z`),
})
const PROVIDED = [persona(1, "build"), persona(2, "plan"), persona(3, "general"), persona(4, "explore")]
const tables: Record<string, Record<string, unknown>[]> = { agent_persona: [] }
const fake = createFakeDb(tables)
const access = createAccessSimulator()

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => {} }))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))
mock.module("#lib/server/assistant-persona.ts", () => ({ clearConsoleAssistantPersonaIfMatches: async () => {} }))
mock.module("#lib/server/persona-default-guard.ts", () => ({ PersonaDefaultGuard: { assertAllowed: async () => {} } }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))

const collection = await import("./+server")
const single = await import("./[id]/+server")

const create = (body: unknown) =>
  collection.POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )
const rename = (id: string, name: string) =>
  single.PATCH(
    routeEvent(
      `http://localhost${PATH}/${id}`,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) },
      { id },
    ),
  )
const inserts = () => fake.writes.filter((write) => write.op === "insert" && write.table === "agent_persona")
const updates = () => fake.writes.filter((write) => write.op === "update" && write.table === "agent_persona")

beforeEach(() => {
  fake.writes.length = 0
  licence.licensed = true
  licence.tier = "community"
  tables.agent_persona = [...PROVIDED, persona(5, "alpha"), persona(9, "foreign", FOREIGN_TENANT_ID)]
  access.signIn(adminPrincipal())
})

describe("Community custom persona limit", () => {
  it("answers 401 without a session and 403 to a member", async () => {
    access.signOut()
    expect((await create({ name: "beta", prompt: "Hi." })).status).toBe(401)
    access.signIn(principal())
    expect((await create({ name: "beta", prompt: "Hi." })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("validates the body before the limit", async () => {
    expect((await create({ name: "beta" })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("creates the second custom persona; built-in and provisioned personas do not count", async () => {
    expect((await create({ name: "beta", prompt: "Hi." })).status).toBe(201)
    expect(inserts()).toHaveLength(1)
  })

  it("refuses a third custom persona with the licence refusal", async () => {
    tables.agent_persona = [...PROVIDED, persona(5, "alpha"), persona(6, "beta")]
    const response = await create({ name: "gamma", prompt: "Hi." })
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string; details: unknown } }
    expect(body.error.code).toBe("license_required")
    expect(body.error.details).toEqual({ requirement: "edition_limit", resource: "customPersonas", limit: 2 })
    expect(inserts()).toEqual([])
  })

  it("refuses while over the limit and never recreates a formerly seeded persona as a row", async () => {
    tables.agent_persona = [persona(1, "build"), persona(5, "alpha"), persona(6, "beta"), persona(7, "gamma")]
    expect((await create({ name: "delta", prompt: "Hi." })).status).toBe(403)
    expect((await create({ name: "documentation", prompt: "Docs." })).status).toBe(409)
    expect(inserts()).toEqual([])
  })

  it("counts a kept former seed as custom, so renaming it is an ordinary custom edit", async () => {
    tables.agent_persona = [...PROVIDED, persona(5, "alpha"), persona(6, "code-review")]
    expect((await rename(persona(6, "code-review").id, "my-reviewer")).status).toBe(200)
    expect(updates()).toHaveLength(1)
    expect((await rename(persona(5, "alpha").id, "alpha-two")).status).toBe(200)
  })

  it("never limits Enterprise", async () => {
    licence.tier = "enterprise"
    tables.agent_persona = [...PROVIDED, persona(5, "alpha"), persona(6, "beta"), persona(7, "gamma")]
    expect((await create({ name: "delta", prompt: "Hi." })).status).toBe(201)
    expect((await rename(persona(5, "alpha").id, "my-reviewer")).status).toBe(200)
  })
})
