import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const queried: string[] = []

import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))
import * as actualNotices from "#lib/server/audit-notices.ts"
mock.module("#lib/server/audit-notices.ts", () => ({
  ...actualNotices,
  readAuditNotices: async (tenantId: string) => {
    queried.push(tenantId)
    return {
      gatewayDropped: {
        events: 1,
        dropped: 4,
        firstDroppedAt: "2026-12-01T00:00:00.000Z",
        lastDroppedAt: "2026-12-01T01:00:00.000Z",
        byKind: [{ kind: "chat_outcome", reason: "outbox_full", dropped: 4 }],
      },
    }
  },
}))

const { GET } = await import("./+server")

function get(query = "") {
  return GET(routeEvent(`http://localhost/api/v1/audit-trail/notices${query}`) as never)
}

describe("GET /api/v1/audit-trail/notices", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    queried.length = 0
  })

  it("answers 401 for an anonymous caller and 403 without view_audit_trail", async () => {
    access.signOut()
    expect((await get()).status).toBe(401)
    access.signIn(principal())
    expect((await get()).status).toBe(403)
    expect(queried).toEqual([])
  })

  it("needs no licence and answers the caller's own tenant with no-store", async () => {
    access.signIn(principal({ flags: { view_audit_trail: true } }))
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: { gatewayDropped: { dropped: number } } }
    expect(body.data.gatewayDropped.dropped).toBe(4)
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    await get()
    expect(queried).toEqual([HOME_TENANT_ID, FOREIGN_TENANT_ID])
  })

  it("refuses query parameters", async () => {
    expect((await get("?tenantId=x")).status).toBe(400)
    expect(queried).toEqual([])
  })
})
