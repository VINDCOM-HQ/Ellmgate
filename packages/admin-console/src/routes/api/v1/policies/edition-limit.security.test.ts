import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLicense from "#lib/server/license-features.ts"

const access = createAccessSimulator()
const licence = { licensed: true, tier: "community" }
const policy = (n: number, tenantId = HOME_TENANT_ID) => ({
  id: `33333333-0000-4000-8000-00000000000${n}`,
  tenantId,
  name: `Policy ${n}`,
  type: "tool",
  rules: [],
  controls: [],
  roleIds: [],
  userIds: [],
  priority: n * 10,
  enabled: true,
  createdAt: new Date(`2026-01-0${n}T00:00:00Z`),
})
const homePolicies = (count: number) => Array.from({ length: count }, (_, index) => policy(index + 1))
const tables: Record<string, Record<string, unknown>[]> = { policy: [] }
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => {} }))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))

const collection = await import("./+server")
const single = await import("./[id]/+server")

const request = (method: string, body: unknown, path = "/api/v1/policies") =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const create = (
  body: unknown = { name: "New", type: "tool", rules: [{ permission: "read", pattern: "*", action: "allow" }] },
) => collection.POST({ request: request("POST", body) } as never)
const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/policies/${id}`), params: { id } } as never)
const remove = (id: string) =>
  single.DELETE({ request: request("DELETE", undefined, `/api/v1/policies/${id}`), params: { id } } as never)
const writes = (op: "insert" | "update" | "delete") =>
  fake.writes.filter((write) => write.op === op && write.table === "policy")

beforeEach(() => {
  fake.writes.length = 0
  licence.licensed = true
  licence.tier = "community"
  tables.policy = [...homePolicies(4), policy(9, FOREIGN_TENANT_ID)]
  access.signIn(adminPrincipal())
})

describe("Community policy limit", () => {
  it("answers 401 without a session and 403 without the security permission", async () => {
    access.signOut()
    expect((await create()).status).toBe(401)
    access.signIn(principal())
    expect((await create()).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("validates the body before the limit", async () => {
    tables.policy = homePolicies(5)
    expect((await create({ name: "", type: "tool" })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("creates the fifth policy and ignores another tenant's rows", async () => {
    expect((await create()).status).toBe(201)
    expect(writes("insert")).toHaveLength(1)
  })

  it("refuses the sixth policy with the licence refusal", async () => {
    tables.policy = homePolicies(5)
    const response = await create()
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string; details: unknown } }
    expect(body.error.code).toBe("license_required")
    expect(body.error.details).toEqual({ requirement: "edition_limit", resource: "policies", limit: 5 })
    expect(writes("insert")).toEqual([])
  })

  it("keeps every policy over the limit editable and deletable", async () => {
    tables.policy = homePolicies(7)
    expect((await create()).status).toBe(403)
    expect((await update(policy(7).id, { enabled: false })).status).toBe(200)
    expect((await update(policy(6).id, { name: "Renamed" })).status).toBe(200)
    expect(writes("update").length).toBeGreaterThanOrEqual(2)
    expect((await remove(policy(7).id)).status).toBeLessThan(300)
    expect(writes("delete")).toHaveLength(1)
  })

  it("never limits Enterprise", async () => {
    licence.tier = "enterprise"
    tables.policy = homePolicies(8)
    expect((await create()).status).toBe(201)
  })
})
