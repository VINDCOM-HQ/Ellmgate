import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  ADMIN_USER_ID,
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualAudit from "#lib/server/audit.ts"

const PATH = "/api/v1/usage/adjustments"
const HOME_DEPARTMENT_ID = "d1000000-0000-4000-8000-000000000001"
const FOREIGN_DEPARTMENT_ID = "d9000000-0000-4000-8000-000000000009"
const HOME_USER_ROW_ID = "u1000000-0000-4000-8000-000000000001"

const access = createAccessSimulator()
const fake = createFakeDb({
  department: [
    { id: HOME_DEPARTMENT_ID, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_DEPARTMENT_ID, tenantId: FOREIGN_TENANT_ID },
  ],
  user: [{ id: HOME_USER_ROW_ID, tenantId: HOME_TENANT_ID, idpUserId: ADMIN_USER_ID }],
  usage_adjustment: [
    {
      id: "a1000000-0000-4000-8000-000000000001",
      tenantId: HOME_TENANT_ID,
      reason: "home",
      createdAt: new Date("2026-11-02T00:00:00Z"),
    },
    {
      id: "a2000000-0000-4000-8000-000000000002",
      tenantId: HOME_TENANT_ID,
      reason: "home-older",
      createdAt: new Date("2026-11-01T00:00:00Z"),
    },
    {
      id: "a9000000-0000-4000-8000-000000000009",
      tenantId: FOREIGN_TENANT_ID,
      reason: "foreign",
      createdAt: new Date("2026-11-03T00:00:00Z"),
    },
  ],
})

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requirePermission: access.requirePermission,
}))
const auditDetails: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditDetails.push(options?.details)
  },
}))
mock.module("#db", () => ({ db: fake.db }))

const { GET, POST } = await import("./+server")

const list = (search = "?from=2026-11-01&to=2026-11-30") =>
  GET(routeEvent(`http://localhost${PATH}${search}`, { method: "GET" }))
const create = (body: unknown) =>
  POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

const validAdjustment = {
  departmentId: HOME_DEPARTMENT_ID,
  periodStart: "2026-11-01",
  periodEnd: "2026-11-30",
  costMicroCentsDelta: -500,
  reason: "Refund for an outage",
}

beforeEach(() => {
  fake.writes.length = 0
  auditDetails.length = 0
  access.signIn(principal({ userId: ADMIN_USER_ID, flags: { manage_departments: true } }))
})

describe("/api/v1/usage/adjustments", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await list()).status).toBe(401)
    expect((await create(validAdjustment)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member without manage_departments", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    expect((await list()).status).toBe(403)
    expect((await create(validAdjustment)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
  })

  it("lists only the caller's tenant", async () => {
    const response = await list()
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: Array<{ reason: string }>; nextCursor: string | null }
    expect(body.data.map((row) => row.reason)).toEqual(["home", "home-older"])
    expect(body.nextCursor).toBeNull()
  })

  it("pages newest first by cursor within one date range", async () => {
    const first = (await (await list("?from=2026-11-01&to=2026-11-30&limit=1")).json()) as {
      data: Array<{ reason: string }>
      nextCursor: string
    }
    expect(first.data.map((row) => row.reason)).toEqual(["home"])
    const second = (await (await list(`?from=2026-11-01&to=2026-11-30&limit=1&cursor=${first.nextCursor}`)).json()) as {
      data: Array<{ reason: string }>
      nextCursor: string | null
    }
    expect(second.data.map((row) => row.reason)).toEqual(["home-older"])
    expect(second.nextCursor).toBeNull()
    expect((await list(`?from=2026-10-01&to=2026-11-30&cursor=${first.nextCursor}`)).status).toBe(400)
  })

  it("records an adjustment against the caller's tenant", async () => {
    const response = await create({ ...validAdjustment, tenantId: FOREIGN_TENANT_ID })
    expect(response.status).toBe(201)
    const created = (await response.json()) as { data: { id: string } }
    expect(response.headers.get("Location")).toBe(`${PATH}/${created.data.id}`)
    const insert = fake.writes.find((write) => write.op === "insert")
    expect((insert?.values as { tenantId: string }).tenantId).toBe(HOME_TENANT_ID)
    expect(auditDetails).toEqual([
      expect.objectContaining({
        adjustmentId: created.data.id,
        change: expect.objectContaining({
          v: 1,
          fields: expect.arrayContaining(["departmentId", "costMicroCentsDelta", "reason"]),
        }),
      }),
    ])
  })

  it("refuses a department from a foreign tenant with 400", async () => {
    expect((await create({ ...validAdjustment, departmentId: FOREIGN_DEPARTMENT_ID })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("answers 400 to a missing or malformed date range", async () => {
    expect((await list("")).status).toBe(400)
    expect((await list("?from=2026-11-01")).status).toBe(400)
    expect((await list("?from=yesterday&to=2026-11-30")).status).toBe(400)
    expect((await list("?from=2026-11-01&to=2026-11-30&limit=0")).status).toBe(400)
    expect((await list("?from=2026-11-01&to=2026-11-30&offset=1")).status).toBe(400)
  })

  it("answers 400 to an invalid adjustment body", async () => {
    for (const body of [
      { ...validAdjustment, reason: "" },
      { ...validAdjustment, costMicroCentsDelta: 1.5 },
      { ...validAdjustment, departmentId: "not-a-uuid" },
      { ...validAdjustment, periodStart: "01/11/2026" },
    ]) {
      expect((await create(body)).status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })
})
