import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const state = { licensed: true, editionPresent: true }
const queried: Array<{ tenantId: string; options: unknown }> = []

import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))
mock.module("#lib/server/observability-license.ts", () => ({
  requireAuditTrailLicense: async () => {
    if (!state.licensed) throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
  },
}))
mock.module("#lib/server/enterprise/loaders/audit-trail.ts", () => ({
  loadAuditTrail: async () => {
    if (!state.editionPresent) throw new EnterpriseEditionRequired()
    return {
      deviceReporting: async (tenantId: string, options: unknown) => {
        queried.push({ tenantId, options })
        return {
          devices: [
            {
              deviceId: "dev-1",
              agentType: "desktop",
              delivery: "reports",
              lastSequence: 41,
              lastRecordAt: null,
              lastReportAt: "2026-12-09T11:00:00.000Z",
              reportedRecords: 42,
              integrityAlerts: 0,
              findings: 0,
              lastFinding: null,
              lastFindingAt: null,
              silent: false,
            },
          ],
          summary: { devices: 1, reportingByOsLog: 1, silent: 0, withFindings: 0 },
          truncated: false,
        }
      },
    }
  },
}))

const { GET } = await import("./+server")

function get(query = "") {
  return GET(routeEvent(`http://localhost/api/v1/audit-trail/device-reporting${query}`) as never)
}

describe("GET /api/v1/audit-trail/device-reporting", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    state.licensed = true
    state.editionPresent = true
    queried.length = 0
  })

  it("answers 401 for an anonymous caller and 403 without view_audit_trail", async () => {
    access.signOut()
    expect((await get()).status).toBe(401)
    access.signIn(principal({ flags: { manage_security: true } }))
    expect((await get()).status).toBe(403)
    expect(queried).toEqual([])
  })

  it("answers the licence 403 and the edition 403", async () => {
    state.licensed = false
    expect((await get()).status).toBe(403)
    state.licensed = true
    state.editionPresent = false
    expect((await get()).status).toBe(403)
    expect(queried).toEqual([])
  })

  it("reports the caller's own tenant with no-store", async () => {
    access.signIn(principal({ flags: { view_audit_trail: true } }))
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: { summary: { reportingByOsLog: number } } }
    expect(body.data.summary.reportingByOsLog).toBe(1)
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    await get("?limit=25")
    expect(queried).toEqual([
      { tenantId: HOME_TENANT_ID, options: {} },
      { tenantId: FOREIGN_TENANT_ID, options: { limit: 25 } },
    ])
  })

  it("refuses an out of range limit and unknown query parameters", async () => {
    for (const query of ["?limit=0", "?limit=501", "?limit=abc", "?deviceId=x"]) {
      expect((await get(query)).status).toBe(400)
    }
    expect(queried).toEqual([])
  })
})
