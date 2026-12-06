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

const PATH = "/api/v1/usage/adjustments"
const HOME_ADJUSTMENT_ID = "a1000000-0000-4000-8000-000000000001"
const FOREIGN_ADJUSTMENT_ID = "a9000000-0000-4000-8000-000000000009"

const access = createAccessSimulator()
const fake = createFakeDb({
  usage_adjustment: [
    { id: HOME_ADJUSTMENT_ID, tenantId: HOME_TENANT_ID, reason: "home" },
    { id: FOREIGN_ADJUSTMENT_ID, tenantId: FOREIGN_TENANT_ID, reason: "foreign" },
  ],
})

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requirePermission: access.requirePermission,
}))
mock.module("#db", () => ({ db: fake.db }))

const { GET } = await import("./+server")

const read = (id: string) => GET(routeEvent(`http://localhost${PATH}/${id}`, { method: "GET" }, { id }))

beforeEach(() => {
  access.signIn(principal({ userId: ADMIN_USER_ID, flags: { manage_departments: true } }))
})

describe("GET /api/v1/usage/adjustments/{id}", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await read(HOME_ADJUSTMENT_ID)).status).toBe(401)
  })

  it("answers 403 to a member without manage_departments", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    expect((await read(HOME_ADJUSTMENT_ID)).status).toBe(403)
  })

  it("needs no CSRF token because it only reads", () => {
    expect(requiresCsrfCheck(`${PATH}/${HOME_ADJUSTMENT_ID}`, "GET")).toBe(false)
  })

  it("reads one adjustment of the caller's tenant", async () => {
    const response = await read(HOME_ADJUSTMENT_ID)
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: { id: string; reason: string } }).data).toMatchObject({
      id: HOME_ADJUSTMENT_ID,
      reason: "home",
    })
  })

  it("answers 404 for an adjustment of another tenant", async () => {
    expect((await read(FOREIGN_ADJUSTMENT_ID)).status).toBe(404)
  })

  it("answers 400 invalid_request with an issue at id for a malformed id", async () => {
    const response = await read("not-a-uuid")
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string; details: { issues: Array<{ path: string }> } } }
    expect(body.error.code).toBe("invalid_request")
    expect(body.error.details.issues.map((issue) => issue.path)).toEqual(["id"])
  })
})
