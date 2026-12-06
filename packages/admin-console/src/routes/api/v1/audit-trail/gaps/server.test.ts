import { describe, it, expect, mock, beforeEach } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const queriedTenants: string[] = []
const queriedOptions: unknown[] = []

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))

mock.module("#lib/server/observability-license.ts", () => ({
  requireAuditTrailLicense: async () => undefined,
}))

mock.module("#lib/server/audit-gap-query.ts", () => ({
  queryAuditGapSummary: async (tenantId: string, options: { deviceId?: string }) => {
    queriedTenants.push(tenantId)
    queriedOptions.push(options)
    return options.deviceId
      ? {
          devices: [{ deviceId: "dev-1", gaps: [{ missingCount: 2 }] }],
          deviceCount: 1,
          gapCount: 1,
          missingEventCount: 2,
          truncated: false,
        }
      : {
          devices: [{ deviceId: "dev-1", gaps: [{ missingCount: 2 }] }],
          deviceCount: 900,
          gapCount: 40,
          missingEventCount: 70,
          truncated: true,
        }
  },
}))

const { GET } = await import("./+server")

const gapsEvent = (query = "") => routeEvent(`http://localhost/api/v1/audit-trail/gaps${query}`)

describe("GET /api/v1/audit-trail/gaps", () => {
  beforeEach(() => {
    queriedTenants.length = 0
    queriedOptions.length = 0
    access.signIn(adminPrincipal())
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await GET(gapsEvent())).status).toBe(401)
  })

  it("returns 403 for a member without view_audit_trail", async () => {
    access.signIn(principal())
    expect((await GET(gapsEvent())).status).toBe(403)
  })

  it("queries only the caller's tenant", async () => {
    access.signIn(principal({ flags: { view_audit_trail: true } }))
    expect((await GET(gapsEvent())).status).toBe(200)
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    await GET(gapsEvent())
    expect(queriedTenants).toEqual([HOME_TENANT_ID, FOREIGN_TENANT_ID])
  })

  it("filters by device and summarises", async () => {
    const body = (await (await GET(gapsEvent("?deviceId=dev-1"))).json()) as {
      data: { summary: { deviceCount: number; missingEventCount: number } }
    }
    expect(body.data.summary).toEqual({ deviceCount: 1, gapCount: 1, missingEventCount: 2 })
    expect(queriedOptions).toEqual([{ deviceId: "dev-1" }])
  })

  it("answers the totals from the whole window and says when the device list was cut", async () => {
    const response = await GET(gapsEvent())
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as {
      data: { devices: unknown[]; summary: Record<string, number>; truncated: boolean }
    }
    expect(body.data.summary).toEqual({ deviceCount: 900, gapCount: 40, missingEventCount: 70 })
    expect(body.data.devices).toHaveLength(1)
    expect(body.data.truncated).toBe(true)
    expect(queriedOptions).toEqual([{}])
  })

  it("returns 400 for an oversized device filter", async () => {
    expect((await GET(gapsEvent(`?deviceId=${"x".repeat(300)}`))).status).toBe(400)
  })
})
