import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { AuditRecording } from "@vindcom/platform-core/schemas/audit-recording"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import {
  ADMIN_USER_ID,
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const GROUP = "d1000000-0000-4000-8000-0000000000e1"

const access = createAccessSimulator()
const state: {
  licensed: boolean
  editionPresent: boolean
  refuseGroup: boolean
  stored: AuditRecording.DestinationPolicy
} = {
  licensed: true,
  editionPresent: true,
  refuseGroup: false,
  stored: { default: "both", overrides: [] },
}
const reads: string[] = []
const replaced: Array<{ tenantId: string; policy: AuditRecording.DestinationPolicy; actorId: string | null }> = []
const audits: Array<Record<string, unknown> | undefined> = []
const published: Array<[string, string]> = []
const licenceChecks: string[] = []

import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({ ...actualAuth, requireRole: access.requireRole }))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => ADMIN_USER_ID }))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    licenceChecks.push(feature)
    if (!state.licensed) throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
  },
}))
import * as actualAudit from "#lib/server/audit.ts"
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: unknown, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: async (tenantId: string, source: string) => {
      published.push([tenantId, source])
    },
  },
}))
mock.module("#lib/server/enterprise/loaders/audit-trail.ts", () => ({
  loadAuditTrail: async () => {
    if (!state.editionPresent) throw new EnterpriseEditionRequired()
    return {
      destinations: {
        read: async (tenantId: string) => {
          reads.push(tenantId)
          return {
            default: state.stored.default,
            overrides: state.stored.overrides.map((override) => ({ ...override, label: "Engineering" })),
            groups: [{ groupId: GROUP, label: "Engineering", tokenClass: "link", revoked: false }],
          }
        },
        replace: async (tenantId: string, policy: AuditRecording.DestinationPolicy, actorId: string | null) => {
          if (state.refuseGroup) throw new ApiError(400, "This device group does not exist", "validation_error")
          replaced.push({ tenantId, policy, actorId })
          const before = state.stored
          state.stored = policy
          return { before, after: policy }
        },
      },
    }
  },
}))

const { GET, PUT } = await import("./+server")

const URL_BASE = "http://localhost/api/v1/audit-trail/destinations"

function get(query = "") {
  return GET(routeEvent(`${URL_BASE}${query}`) as never)
}

function put(body: unknown) {
  return PUT(
    routeEvent(URL_BASE, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  )
}

describe("/api/v1/audit-trail/destinations", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    state.licensed = true
    state.editionPresent = true
    state.refuseGroup = false
    state.stored = { default: "both", overrides: [] }
    reads.length = 0
    replaced.length = 0
    audits.length = 0
    published.length = 0
    licenceChecks.length = 0
  })

  it("answers 401 before anything else for an anonymous caller", async () => {
    access.signOut()
    expect((await get()).status).toBe(401)
    expect((await put({ default: "both", overrides: [] })).status).toBe(401)
    expect(licenceChecks).toEqual([])
  })

  it("lets an audit reader read, but only manage_security change the destinations", async () => {
    access.signIn(principal({ flags: { view_audit_trail: true } }))
    const read = await get()
    expect(read.status).toBe(200)
    expect(read.headers.get("cache-control")).toBe("no-store")
    expect((await put({ default: "console", overrides: [] })).status).toBe(403)
    expect(replaced).toEqual([])
    access.signIn(principal())
    expect((await get()).status).toBe(403)
  })

  it("answers the licence 403 without the audit export licence and the edition 403 without the module", async () => {
    state.licensed = false
    expect((await get()).status).toBe(403)
    expect((await put({ default: "console", overrides: [] })).status).toBe(403)
    expect(licenceChecks).toEqual(["auditExport", "auditExport"])
    state.licensed = true
    state.editionPresent = false
    const refused = await get()
    expect(refused.status).toBe(403)
    expect(((await refused.json()) as { code?: string; error?: { code?: string } }).error?.code ?? "").toBe(
      "license_required",
    )
  })

  it("replaces the policy, records which settings changed without their values, and publishes a config change", async () => {
    const response = await put({
      default: "os_log",
      overrides: [{ groupId: GROUP.toUpperCase(), destination: "console" }],
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(replaced).toEqual([
      {
        tenantId: HOME_TENANT_ID,
        policy: { default: "os_log", overrides: [{ groupId: GROUP, destination: "console" }] },
        actorId: ADMIN_USER_ID,
      },
    ])
    expect(audits).toEqual([
      {
        resource: "audit_destination",
        action: "update",
        resourceId: undefined,
        route: undefined,
        forceLog: true,
        details: { change: { v: 1, fields: ["default", "overrides"], masked: [] } },
      },
    ])
    expect(JSON.stringify(audits)).not.toContain(GROUP)
    expect(published).toEqual([[HOME_TENANT_ID, "audit-destination"]])
    const body = (await response.json()) as { data: { default: string } }
    expect(body.data.default).toBe("os_log")
  })

  it("refuses a body outside the contract without writing, auditing or publishing", async () => {
    for (const body of [
      { default: "everywhere", overrides: [] },
      { default: "both" },
      { default: "both", overrides: [], tenantId: FOREIGN_TENANT_ID },
      { default: "both", overrides: [{ groupId: "group-1", destination: "console" }] },
      {
        default: "both",
        overrides: [
          { groupId: GROUP, destination: "console" },
          { groupId: GROUP, destination: "os_log" },
        ],
      },
    ]) {
      expect((await put(body)).status).toBe(400)
    }
    expect((await get("?tenantId=x")).status).toBe(400)
    expect(replaced).toEqual([])
    expect(audits).toEqual([])
    expect(published).toEqual([])
  })

  it("does not audit or publish when the module refuses a group", async () => {
    state.refuseGroup = true
    expect((await put({ default: "both", overrides: [{ groupId: GROUP, destination: "console" }] })).status).toBe(400)
    expect(audits).toEqual([])
    expect(published).toEqual([])
  })

  it("reads and writes only the caller's own tenant", async () => {
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    await get()
    await put({ default: "console", overrides: [] })
    expect(reads.every((tenantId) => tenantId === FOREIGN_TENANT_ID)).toBe(true)
    expect(replaced.map((entry) => entry.tenantId)).toEqual([FOREIGN_TENANT_ID])
    expect(published).toEqual([[FOREIGN_TENANT_ID, "audit-destination"]])
  })
})
