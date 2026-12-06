import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
  HOME_TENANT_ID,
} from "#lib/server/route-access.test-fixture.ts"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()
const access = createAccessSimulator()
const scopes: string[] = []
mock.module("#lib/server/department-auth.ts", () => ({ requireAnyPermission: access.requireAnyPermission }))
mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, fn: (tx: unknown) => Promise<unknown>) => {
    scopes.push(tenantId)
    return fn({
      select: () => ({
        from: () => ({
          where: async () => [
            {
              heldCount: 2,
              settledCount: 1,
              heldTokens: "100",
              heldCostMicroCents: "200",
              unpricedHeldCount: 1,
              oldestHeldAt: "2026-11-17 01:30:00+00",
            },
          ],
        }),
      }),
    })
  },
}))
const { GET } = await import("./+server")
describe("reservation diagnostics authorization and bounds", () => {
  beforeEach(() => {
    scopes.length = 0
    access.signIn(adminPrincipal())
  })
  it("rejects unauthenticated and department-only callers", async () => {
    access.signOut()
    expect((await GET(routeEvent("http://localhost/api/v1/usage/reservations"))).status).toBe(401)
    access.signIn(principal({ flags: { view_department_usage: true } }))
    expect((await GET(routeEvent("http://localhost/api/v1/usage/reservations"))).status).toBe(403)
    expect(scopes).toHaveLength(0)
  })
  it("rejects unbounded history queries", async () => {
    expect((await GET(routeEvent("http://localhost/api/v1/usage/reservations?days=366"))).status).toBe(400)
    expect(scopes).toHaveLength(0)
  })
  it("uses the authenticated deployment scope and returns no-store diagnostic counts", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    const response = await GET(routeEvent("http://localhost/api/v1/usage/reservations?tenantId=foreign"))
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(scopes).toEqual([HOME_TENANT_ID])
    const json = await response.json()
    expect(Object.keys(json)).toEqual(["data"])
    expect(Object.keys(json.data)).toEqual(["ordinary", "integration"])
    expect(json.data.ordinary).toMatchObject({ heldCount: 2, heldTokens: 100, unpricedHeldCount: 1 })
    expect(json.data.integration).toMatchObject({ heldCount: 2, settledCount: 1, heldCostMicroCents: 200 })
    expect(json.data.ordinary.oldestHeldAt).toBe("2026-11-17T01:30:00.000Z")
  })
})
