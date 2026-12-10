import { beforeEach, describe, expect, it, mock } from "bun:test"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import {
  PRINCIPALS,
  createSessionAccess,
  isCsrfGuarded,
  sessionEvent,
} from "#lib/server/session-route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualPolicy from "#lib/server/session-export/policy.ts"
import * as actualAccess from "#lib/server/session-export/access.ts"
import * as actualAudit from "#lib/server/session-export/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"

const HOME_ROLE_ID = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE_ID = "c9000000-0000-4000-8000-000000000009"
const PATH = "/api/v1/session-export-policy"

const access = createSessionAccess()
const saved: Array<{ tenantId: string; policy: SessionExport.Policy }> = []
const loads: string[] = []
const fake = createFakeDb({
  role: [
    { id: HOME_ROLE_ID, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE_ID, tenantId: FOREIGN_TENANT_ID },
  ],
})

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/session-export/policy.ts", () => ({
  ...actualPolicy,
  loadStoredPolicy: async (tenantId: string) => {
    loads.push(tenantId)
    return { policy: SessionExport.DEFAULT_POLICY, configured: false, updatedAt: null }
  },
  resolveEdition: async () => ({ enterprise: true, dataProtection: true }),
  saveSessionExportPolicy: async (tenantId: string, policy: SessionExport.Policy) => {
    saved.push({ tenantId, policy })
    return {
      before: SessionExport.DEFAULT_POLICY,
      after: { policy, configured: true, updatedAt: "2026-11-17T01:30:00Z" },
    }
  },
}))
mock.module("#lib/server/session-export/access.ts", () => ({
  ...actualAccess,
  resolveExportActor: async (auth: { tenantId: string; userId: string }) => ({
    tenantId: auth.tenantId,
    userId: auth.userId,
    email: "",
    isAdmin: access.current()?.flags.admin === true,
    roleIds: [],
    departmentId: null,
    departmentAncestry: [],
  }),
}))
mock.module("#lib/server/session-export/audit.ts", () => ({ ...actualAudit, auditExport: async () => undefined }))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: { ...actualPublisher.ConfigPublisher, publishConfigChanged: async () => undefined },
}))

const { GET, PATCH } = await import("./+server")

const url = `http://localhost${PATH}`
const get = () => GET(sessionEvent(url))
const patch = (body: unknown, csrf: boolean | string = true) =>
  PATCH(sessionEvent(url, { method: "PATCH", body, csrf }))

const policyWith = (overrides: Partial<SessionExport.Policy>) => ({ ...SessionExport.DEFAULT_POLICY, ...overrides })

beforeEach(() => {
  saved.length = 0
  loads.length = 0
  access.signIn(PRINCIPALS.admin)
})

describe("GET /api/v1/session-export-policy", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await get()).status).toBe(401)
  })

  it("lets a member read the policy of their own tenant only", async () => {
    access.signIn(PRINCIPALS.member)
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: { viewer: { isAdmin: boolean } } }
    expect(body.data.viewer.isAdmin).toBe(false)
    expect(loads).toEqual([HOME_TENANT_ID])
  })
})

describe("PATCH /api/v1/session-export-policy", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await patch(policyWith({}))).status).toBe(401)
    expect(saved).toEqual([])
  })

  it("answers 403 to a member without the admin role", async () => {
    access.signIn(PRINCIPALS.member)
    expect((await patch(policyWith({}))).status).toBe(403)
    expect(saved).toEqual([])
  })

  it("answers 403 without the CSRF token, before anything is saved", async () => {
    expect(isCsrfGuarded(PATH, "PATCH")).toBe(true)
    expect((await patch(policyWith({}), false)).status).toBe(403)
    expect((await patch(policyWith({}), "forged-token")).status).toBe(403)
    expect(saved).toEqual([])
  })

  it("saves a valid policy for the caller's tenant", async () => {
    const response = await patch(policyWith({ supportRoleIds: [HOME_ROLE_ID] }))
    expect(response.status).toBe(200)
    expect(saved.map((entry) => entry.tenantId)).toEqual([HOME_TENANT_ID])
  })

  it("saves the chat download setting when an administrator switches it off", async () => {
    const response = await patch(policyWith({ ownerCanDownload: false }))
    expect(response.status).toBe(200)
    expect(saved.map((entry) => entry.policy.ownerCanDownload)).toEqual([false])
  })

  it("accepts a body from an older client that does not send the download setting", async () => {
    const { ownerCanDownload: _omitted, ...older } = SessionExport.DEFAULT_POLICY
    const response = await patch(older)
    expect(response.status).toBe(200)
    expect(saved).toHaveLength(1)
    expect(saved[0]?.policy.ownerCanDownload).toBeUndefined()
  })

  it("refuses a download setting that is not a boolean with 400", async () => {
    expect((await patch({ ...policyWith({}), ownerCanDownload: "off" })).status).toBe(400)
    expect(saved).toEqual([])
  })

  it("refuses a support role that belongs to a foreign tenant with 400", async () => {
    const response = await patch(policyWith({ supportRoleIds: [FOREIGN_ROLE_ID] }))
    expect(response.status).toBe(400)
    expect(saved).toEqual([])
  })

  it("refuses an invalid body with 400", async () => {
    for (const body of [
      { enabled: "yes" },
      policyWith({ supportRoleIds: ["not-a-uuid"] }),
      policyWith({ defaultTtlDays: 99, maxTtlDays: 1 }),
      { ...policyWith({}), tenantId: FOREIGN_TENANT_ID },
    ]) {
      expect((await patch(body)).status).toBe(400)
    }
    expect(saved).toEqual([])
  })
})
