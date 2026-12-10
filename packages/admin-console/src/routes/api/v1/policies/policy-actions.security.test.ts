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
const FOREIGN_POLICY = "e9000000-0000-4000-8000-000000000009"
const HOME_POLICY = "e1000000-0000-4000-8000-000000000001"

const fake = createFakeDb({
  policy: [
    { id: HOME_POLICY, tenantId: HOME_TENANT_ID, name: "Home", type: "tool", rules: [], roleIds: [], priority: 0 },
    {
      id: FOREIGN_POLICY,
      tenantId: FOREIGN_TENANT_ID,
      name: "Foreign",
      type: "tool",
      rules: [],
      roleIds: [],
      priority: 0,
    },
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

const collection = await import("./+server")
const single = await import("./[id]/+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

const request = (method: string, body: unknown, path = "/api/v1/policies") =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

const create = (rules: unknown[]) =>
  collection.POST({ request: request("POST", { name: "Edits", type: "tool", rules }) } as never)

const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/policies/${id}`), params: { id } } as never)

const writes = (op: "insert" | "update") => fake.writes.filter((write) => write.op === op && write.table === "policy")

describe("policy actions on the policy routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
  })

  it("accepts the four actions, stores the legacy ask_allow_session as ask and keeps ask every time", async () => {
    const rules = [
      { permission: "read", pattern: "*", action: "allow" },
      { permission: "edit", pattern: "*", action: "ask_allow_session" },
      { permission: "bash", action: "ask" },
      { permission: "glob", pattern: "*", action: "ask_every_time" },
      { permission: "webfetch", pattern: "*", action: "deny" },
    ]
    expect((await create(rules)).status).toBe(201)
    const stored = (writes("insert")[0]?.values as { rules: Record<string, unknown>[] }).rules
    expect(stored.map((rule) => rule.action)).toEqual(["allow", "ask", "ask", "ask_every_time", "deny"])
    expect(stored[2]?.pattern).toBe("*")
  })

  it("refuses a rule with an unknown field instead of dropping it", async () => {
    expect((await create([{ permission: "webfetch", pattern: "*", action: "deny", stray: "x" }])).status).toBe(400)
    expect(writes("insert")).toEqual([])
  })

  it("refuses an unknown action, an empty permission or an oversized pattern", async () => {
    for (const rule of [
      { permission: "edit", pattern: "*", action: "always" },
      { permission: "edit", pattern: "*", action: "askAllowAlways" },
      { permission: "", pattern: "*", action: "allow" },
      { permission: "edit", pattern: "x".repeat(1025), action: "allow" },
      { permission: "bash", pattern: "*", intent: "format", action: "deny" },
    ]) {
      expect((await create([rule])).status).toBe(400)
    }
    expect(writes("insert")).toEqual([])
  })

  it("validates rules on update too", async () => {
    expect((await update(HOME_POLICY, { rules: [{ permission: "edit", action: "sometimes" }] })).status).toBe(400)
    expect(writes("update")).toEqual([])
    expect((await update(HOME_POLICY, { rules: [{ permission: "edit", action: "ask_allow_session" }] })).status).toBe(
      200,
    )
  })

  it("returns 401 unauthenticated and 403 without the admin role", async () => {
    access.signOut()
    expect((await create([])).status).toBe(401)
    access.signIn(principal())
    expect((await create([])).status).toBe(403)
    expect((await update(HOME_POLICY, { rules: [] })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires the CSRF token for state changes", () => {
    expect(requiresCsrfCheck("/api/v1/policies", "POST")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/policies/${HOME_POLICY}`, "PATCH")).toBe(true)
  })

  it("cannot change another tenant's policy (IDOR)", async () => {
    const response = await update(FOREIGN_POLICY, { rules: [{ permission: "edit", action: "allow" }] })
    expect(response.status).toBe(404)
    expect(writes("update")).toEqual([])
    await update(HOME_POLICY, { name: "Renamed" })
    expect(equalityFilters(writes("update")[0]?.condition)).toContainEqual({ key: "tenantId", value: HOME_TENANT_ID })
  })
})
