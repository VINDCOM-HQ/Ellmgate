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
const HOME_POLICY = "e1000000-0000-4000-8000-000000000001"
const FOREIGN_POLICY = "e9000000-0000-4000-8000-000000000009"
const HOME_ROLE = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-000000000009"
const ALICE = "d1000000-0000-4000-8000-000000000001"
const BOB = "d2000000-0000-4000-8000-000000000002"
const OUTSIDER = "d9000000-0000-4000-8000-000000000009"
const UNKNOWN_USER = "d8000000-0000-4000-8000-000000000008"

const audits: Array<Record<string, unknown> | undefined> = []

const fake = createFakeDb({
  policy: [
    { id: HOME_POLICY, tenantId: HOME_TENANT_ID, name: "Home", type: "tool", rules: [], roleIds: [], userIds: [] },
    {
      id: FOREIGN_POLICY,
      tenantId: FOREIGN_TENANT_ID,
      name: "Foreign",
      type: "tool",
      rules: [],
      roleIds: [],
      userIds: [],
    },
  ],
  role: [
    { id: HOME_ROLE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE, tenantId: FOREIGN_TENANT_ID },
  ],
  user: [
    { id: ALICE, tenantId: HOME_TENANT_ID },
    { id: BOB, tenantId: HOME_TENANT_ID },
    { id: OUTSIDER, tenantId: FOREIGN_TENANT_ID },
  ],
})

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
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

const create = (targets: Record<string, unknown>) =>
  collection.POST({ request: request("POST", { name: "Targeted", type: "tool", rules: [], ...targets }) } as never)

const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/policies/${id}`), params: { id } } as never)

const writes = (op: "insert" | "update") => fake.writes.filter((write) => write.op === op && write.table === "policy")

describe("policy user targets on the policy routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    audits.length = 0
  })

  it("stores roles and users of the tenant and defaults users to none", async () => {
    expect((await create({ roleIds: [HOME_ROLE], userIds: [ALICE, BOB, ALICE] })).status).toBe(201)
    expect(writes("insert")[0]?.values).toMatchObject({ roleIds: [HOME_ROLE], userIds: [ALICE, BOB] })
    expect(audits[0]?.details).toMatchObject({ targetRoleCount: 1, targetUserCount: 2 })
    expect((audits[0]?.details as { change?: { fields: string[] } }).change?.fields).toContain("userIds")

    expect((await create({})).status).toBe(201)
    expect(writes("insert")[1]?.values).toMatchObject({ roleIds: [], userIds: [] })
  })

  it("updates the user targets of the tenant's own policy", async () => {
    const response = await update(HOME_POLICY, { userIds: [BOB] })
    expect(response.status).toBe(200)
    expect(writes("update")[0]?.values).toEqual({ userIds: [BOB] })
    expect(equalityFilters(writes("update")[0]?.condition)).toContainEqual({ key: "tenantId", value: HOME_TENANT_ID })
    expect(audits[0]?.details).toEqual({ targetUserCount: 1, change: { v: 1, fields: ["userIds"], masked: [] } })
  })

  it("refuses a user or role of another tenant, or one that does not exist (IDOR)", async () => {
    for (const targets of [
      { userIds: [OUTSIDER] },
      { userIds: [ALICE, OUTSIDER] },
      { userIds: [UNKNOWN_USER] },
      { roleIds: [FOREIGN_ROLE] },
    ]) {
      expect((await create(targets)).status).toBe(400)
      expect((await update(HOME_POLICY, targets)).status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })

  it("cannot retarget another tenant's policy (IDOR)", async () => {
    expect((await update(FOREIGN_POLICY, { userIds: [ALICE] })).status).toBe(404)
    for (const write of writes("update")) {
      expect(equalityFilters(write.condition)).toContainEqual({ key: "tenantId", value: HOME_TENANT_ID })
    }
  })

  it("validates the user target list", async () => {
    const tooMany = Array.from(
      { length: 201 },
      (_, index) => `d1000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    )
    for (const userIds of [["not-a-uuid"], [""], "everyone", [42], tooMany]) {
      expect((await create({ userIds })).status).toBe(400)
      expect((await update(HOME_POLICY, { userIds })).status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })

  it("returns 401 unauthenticated and 403 without the admin role", async () => {
    access.signOut()
    expect((await create({ userIds: [ALICE] })).status).toBe(401)
    expect((await update(HOME_POLICY, { userIds: [ALICE] })).status).toBe(401)
    access.signIn(principal())
    expect((await create({ userIds: [ALICE] })).status).toBe(403)
    expect((await update(HOME_POLICY, { userIds: [ALICE] })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires the CSRF token for state changes", () => {
    expect(requiresCsrfCheck("/api/v1/policies", "POST")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/policies/${HOME_POLICY}`, "PATCH")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/policies/${HOME_POLICY}`, "DELETE")).toBe(true)
  })
})
