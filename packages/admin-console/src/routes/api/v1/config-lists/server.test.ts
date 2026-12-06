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

const access = createAccessSimulator()
const HOME_LIST = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_LIST = "c9000000-0000-4000-8000-000000000009"
const tables = {
  managed_config_list: [
    { id: HOME_LIST, tenantId: HOME_TENANT_ID, configKey: "instructions", entries: ["Old rule"] },
    { id: FOREIGN_LIST, tenantId: FOREIGN_TENANT_ID, configKey: "skills", entries: { paths: [], urls: [] } },
  ],
}
const fake = createFakeDb(tables)

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#db", () => ({ db: fake.db }))

const handlers = await import("./+server")
const { GET } = handlers

describe("/api/v1/config-lists", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
  })

  it("is a read-only collection: each list is replaced through PUT /api/v1/config-lists/{configKey}", () => {
    expect(Object.keys(handlers).sort()).toEqual(["GET"])
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await GET(routeEvent("http://localhost/api/v1/config-lists"))).status).toBe(401)
  })

  it("lists only the caller's tenant lists as config key and entries (IDOR negative control)", async () => {
    const response = await GET(routeEvent("http://localhost/api/v1/config-lists"))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: [{ configKey: "instructions", entries: ["Old rule"] }] })
  })

  it("lets a signed-in user who is not an admin read the lists", async () => {
    access.signIn(principal())
    expect((await GET(routeEvent("http://localhost/api/v1/config-lists"))).status).toBe(200)
    expect(fake.writes).toEqual([])
  })
})
