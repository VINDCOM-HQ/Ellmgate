import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualEffective from "#lib/server/elevated-execution/effective.ts"
import * as actualTargets from "#lib/server/elevated-execution/targets.ts"
import * as actualReports from "#lib/server/elevated-execution/reports.ts"

const USER = "b1000000-0000-4000-8000-0000000000a1"
const DEVICE = "d1000000-0000-4000-8000-0000000000a1"
const UNKNOWN = "d9000000-0000-4000-8000-0000000000f1"

const access = createAccessSimulator()
const calls: string[] = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/elevated-execution/effective.ts", () => ({
  ...actualEffective,
  effectiveFor: async (tenantId: string, userId: string, activationId: string) => {
    calls.push(`effective:${tenantId}:${userId}:${activationId}`)
    if (activationId === UNKNOWN) throw new ApiError(404, "Device not found")
    return { mode: "refuse", decidedBy: null, warnings: ["decided_by_default"] }
  },
}))
mock.module("#lib/server/elevated-execution/targets.ts", () => ({
  ...actualTargets,
  loadTargets: async (tenantId: string) => {
    calls.push(`targets:${tenantId}`)
    return { users: [], roles: [], devices: [], groups: [] }
  },
}))
mock.module("#lib/server/elevated-execution/reports.ts", () => ({
  ...actualReports,
  listElevatedReports: async (tenantId: string) => {
    calls.push(`reports:${tenantId}`)
    return []
  },
  listRecentRefusals: async (tenantId: string) => {
    calls.push(`refusals:${tenantId}`)
    return []
  },
}))

const effective = await import("./effective/+server")
const targets = await import("./targets/+server")
const reports = await import("./reports/+server")

const get = (handler: typeof effective.GET, path: string) =>
  handler(routeEvent(`http://localhost/api/v1/elevated-execution/${path}`, { method: "GET" }))

beforeEach(() => {
  calls.length = 0
  access.signIn(adminPrincipal())
})

describe("elevated execution read routes", () => {
  it("answer 401 without a session and 403 without a security or configuration permission", async () => {
    access.signOut()
    expect((await get(effective.GET, `effective?userId=${USER}&activationId=${DEVICE}`)).status).toBe(401)
    expect((await get(targets.GET, "targets")).status).toBe(401)
    expect((await get(reports.GET, "reports")).status).toBe(401)
    access.signIn(principal())
    expect((await get(effective.GET, `effective?userId=${USER}&activationId=${DEVICE}`)).status).toBe(403)
    expect((await get(targets.GET, "targets")).status).toBe(403)
    expect((await get(reports.GET, "reports")).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("scope every read to the caller's tenant and never cache", async () => {
    for (const response of [
      await get(effective.GET, `effective?userId=${USER}&activationId=${DEVICE}`),
      await get(targets.GET, "targets"),
      await get(reports.GET, "reports"),
    ]) {
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
    }
    expect(calls).toEqual([
      `effective:${HOME_TENANT_ID}:${USER}:${DEVICE}`,
      `targets:${HOME_TENANT_ID}`,
      `reports:${HOME_TENANT_ID}`,
      `refusals:${HOME_TENANT_ID}`,
    ])
  })

  it("validates the effective-result query", async () => {
    expect((await get(effective.GET, `effective?userId=${USER}`)).status).toBe(400)
    expect((await get(effective.GET, `effective?userId=bad&activationId=${DEVICE}`)).status).toBe(400)
    expect((await get(effective.GET, `effective?userId=${USER}&activationId=${DEVICE}&x=1`)).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("answers 404 for a device the tenant does not hold", async () => {
    expect((await get(effective.GET, `effective?userId=${USER}&activationId=${UNKNOWN}`)).status).toBe(404)
  })
})
