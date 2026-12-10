import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  createFakeDb,
  equalityFilters,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import * as actualIdentityProviderLicence from "#lib/server/identity-provider-licence.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { communityLicenceContext } from "#lib/enterprise-nav-gates.test-fixture.ts"

const PATH = "/api/v1/department-idp-rules"
const HOME_DEPARTMENT_ID = "d1000000-0000-4000-8000-000000000001"
const FOREIGN_DEPARTMENT_ID = "d9000000-0000-4000-8000-000000000009"
const HOME_RULE_ID = "e1000000-0000-4000-8000-000000000001"
const FOREIGN_RULE_ID = "e9000000-0000-4000-8000-000000000009"

const access = createAccessSimulator()
const fake = createFakeDb({
  department: [
    { id: HOME_DEPARTMENT_ID, tenantId: HOME_TENANT_ID, status: "active" },
    { id: FOREIGN_DEPARTMENT_ID, tenantId: FOREIGN_TENANT_ID, status: "active" },
  ],
  department_idp_rule: [
    { id: HOME_RULE_ID, tenantId: HOME_TENANT_ID, departmentId: HOME_DEPARTMENT_ID, idpGroupId: "home-group" },
    { id: FOREIGN_RULE_ID, tenantId: FOREIGN_TENANT_ID, departmentId: FOREIGN_DEPARTMENT_ID, idpGroupId: "other" },
  ],
})

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))
const audited: Array<{ status: number; options: Record<string, unknown> | undefined }> = []

mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    audited.push({ status, options })
  },
}))
mock.module("#db", () => ({ db: fake.db }))

const licence: { tier: "enterprise" | "community"; checks: string[] } = { tier: "enterprise", checks: [] }
const community = communityLicenceContext()

mock.module("#lib/server/identity-provider-licence.ts", () => ({
  ...actualIdentityProviderLicence,
  requireIdentityProviderLicence: async () => {
    const feature: License.FeatureFlagKey = "oidcSso"
    licence.checks.push(feature)
    if (licence.tier === "enterprise") return
    const message = featureAccessMessage(actualLicenseFeatures.getFeatureAccess(community, feature))
    if (message) throw licenseFeatureRequired(message, feature)
  },
}))

const collection = await import("./+server")
const item = await import("./[id]/+server")

const list = () => collection.GET(routeEvent(`http://localhost${PATH}`, { method: "GET" }))
const create = (body: unknown) =>
  collection.POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )
const read = (id: string) => item.GET(routeEvent(`http://localhost${PATH}/${id}`, { method: "GET" }, { id }))
const update = (id: string, body: unknown) =>
  item.PATCH(
    routeEvent(
      `http://localhost${PATH}/${id}`,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      { id },
    ),
  )
const remove = (id: string) => item.DELETE(routeEvent(`http://localhost${PATH}/${id}`, { method: "DELETE" }, { id }))

const validRule = { departmentId: HOME_DEPARTMENT_ID, idpGroupId: "engineering", priority: 1, enabled: true }

async function issuesOf(response: Response): Promise<unknown> {
  const body = (await response.json()) as { error: { code: string; details?: { issues?: unknown } } }
  expect(body.error.code).toBe("invalid_request")
  return body.error.details?.issues
}

beforeEach(() => {
  fake.writes.length = 0
  audited.length = 0
  licence.tier = "enterprise"
  licence.checks.length = 0
  access.signIn(principal({ flags: { manage_departments: true } }))
})

describe("/api/v1/department-idp-rules", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await list()).status).toBe(401)
    expect((await create(validRule)).status).toBe(401)
    expect((await read(HOME_RULE_ID)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member without manage_departments", async () => {
    access.signIn(principal({ flags: { view_all_usage: true } }))
    expect((await list()).status).toBe(403)
    expect((await create(validRule)).status).toBe(403)
    expect((await read(HOME_RULE_ID)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token for POST and not for GET", () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
    expect(requiresCsrfCheck(`${PATH}/${HOME_RULE_ID}`, "GET")).toBe(false)
  })

  it("lists only the caller's tenant", async () => {
    const response = await list()
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: Array<{ id: string }> }
    expect(body.data.map((rule) => rule.id)).toEqual([HOME_RULE_ID])
  })

  it("creates a rule with a Location that the item route answers", async () => {
    const response = await create(validRule)
    expect(response.status).toBe(201)
    const created = (await response.json()) as { data: { id: string; tenantId: string } }
    expect(created.data.tenantId).toBe(HOME_TENANT_ID)
    expect(response.headers.get("Location")).toBe(`${PATH}/${created.data.id}`)
  })

  it("reads one rule of the caller's tenant", async () => {
    const response = await read(HOME_RULE_ID)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: { id: string; idpGroupId: string } }
    expect(body.data).toMatchObject({ id: HOME_RULE_ID, idpGroupId: "home-group" })
  })

  it("answers 404 for a rule of another tenant", async () => {
    expect((await read(FOREIGN_RULE_ID)).status).toBe(404)
  })

  it("answers 400 invalid_request for a malformed rule id", async () => {
    const response = await read("not-a-uuid")
    expect(response.status).toBe(400)
    expect(await issuesOf(response)).toEqual([{ path: "id", message: expect.any(String) }])
  })

  it("refuses a department of another tenant with an issue at departmentId", async () => {
    const response = await create({ ...validRule, departmentId: FOREIGN_DEPARTMENT_ID })
    expect(response.status).toBe(400)
    expect(await issuesOf(response)).toEqual([{ path: "departmentId", message: "Department not found" }])
    expect(fake.writes).toEqual([])
  })

  it("answers 400 invalid_request to an invalid rule body", async () => {
    for (const body of [
      { ...validRule, departmentId: "x" },
      { ...validRule, idpGroupId: "" },
      { ...validRule, extra: 1 },
    ]) {
      const response = await create(body)
      expect(response.status).toBe(400)
      expect(Array.isArray(await issuesOf(response))).toBe(true)
    }
    expect(fake.writes).toEqual([])
  })
})

describe("PATCH and DELETE /api/v1/department-idp-rules/[id]", () => {
  it("answers 401 without a session and writes nothing", async () => {
    access.signOut()
    expect((await update(HOME_RULE_ID, { enabled: false })).status).toBe(401)
    expect((await remove(HOME_RULE_ID)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member without manage_departments, including view_configuration", async () => {
    for (const flags of [{ view_all_usage: true }, { view_configuration: true }]) {
      access.signIn(principal({ flags }))
      expect((await update(HOME_RULE_ID, { enabled: false })).status).toBe(403)
      expect((await remove(HOME_RULE_ID)).status).toBe(403)
    }
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to an app token without console access even when its role carries manage_departments", async () => {
    access.signIn(principal({ appOnly: true, flags: { manage_departments: true } }))
    expect((await update(HOME_RULE_ID, { enabled: false })).status).toBe(403)
    expect((await remove(HOME_RULE_ID)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token for PATCH and DELETE", () => {
    expect(requiresCsrfCheck(`${PATH}/${HOME_RULE_ID}`, "PATCH")).toBe(true)
    expect(requiresCsrfCheck(`${PATH}/${HOME_RULE_ID}`, "DELETE")).toBe(true)
  })

  it("changes enabled and priority of a rule of the caller's tenant and audits the change", async () => {
    const response = await update(HOME_RULE_ID, { enabled: false, priority: 5 })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: { id: string; enabled: boolean; priority: number } }
    expect(body.data).toMatchObject({ id: HOME_RULE_ID, enabled: false, priority: 5 })
    const [write] = fake.writes
    expect(write).toMatchObject({ op: "update", table: "department_idp_rule", values: { enabled: false, priority: 5 } })
    expect(equalityFilters(write?.condition)).toEqual([
      { key: "tenantId", value: HOME_TENANT_ID },
      { key: "id", value: HOME_RULE_ID },
    ])
    expect(audited).toEqual([
      {
        status: 200,
        options: {
          forceLog: true,
          resource: "department-idp-rules",
          resourceId: HOME_RULE_ID,
          action: "update",
          route: undefined,
          details: {
            resource: "department_idp_rule",
            action: "update",
            ruleId: HOME_RULE_ID,
            change: { v: 1, fields: ["priority", "enabled"], masked: [] },
          },
        },
      },
    ])
  })

  it("deletes a rule of the caller's tenant with 204 and audits the deletion", async () => {
    const response = await remove(HOME_RULE_ID)
    expect(response.status).toBe(204)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const [write] = fake.writes
    expect(write).toMatchObject({ op: "delete", table: "department_idp_rule" })
    expect(equalityFilters(write?.condition)).toEqual([
      { key: "tenantId", value: HOME_TENANT_ID },
      { key: "id", value: HOME_RULE_ID },
    ])
    expect(audited).toEqual([
      {
        status: 204,
        options: {
          forceLog: true,
          resource: "department-idp-rules",
          resourceId: HOME_RULE_ID,
          action: "delete",
          route: undefined,
          details: {
            resource: "department_idp_rule",
            action: "delete",
            ruleId: HOME_RULE_ID,
            idpGroupId: "home-group",
            change: expect.objectContaining({ v: 1, masked: [] }),
          },
        },
      },
    ])
  })

  it("answers 404 for a rule of another tenant and writes nothing (foreign-tenant negative control)", async () => {
    expect((await update(FOREIGN_RULE_ID, { enabled: false })).status).toBe(404)
    expect((await remove(FOREIGN_RULE_ID)).status).toBe(404)
    expect(fake.writes).toEqual([])
    expect(audited).toEqual([])
  })

  it("answers 400 invalid_request for a malformed rule id", async () => {
    for (const response of [await update("not-a-uuid", { enabled: true }), await remove("../etc")]) {
      expect(response.status).toBe(400)
      expect(await issuesOf(response)).toEqual([{ path: "id", message: expect.any(String) }])
    }
    expect(fake.writes).toEqual([])
  })

  it("answers 400 invalid_request to an invalid change and writes nothing", async () => {
    for (const body of [
      {},
      { enabled: "false" },
      { priority: -1 },
      { priority: 1.5 },
      { priority: 1_000_001 },
      { idpGroupId: "other" },
      { departmentId: FOREIGN_DEPARTMENT_ID },
      { tenantId: FOREIGN_TENANT_ID, enabled: true },
    ]) {
      const response = await update(HOME_RULE_ID, body)
      expect(response.status).toBe(400)
      expect(Array.isArray(await issuesOf(response))).toBe(true)
    }
    expect(fake.writes).toEqual([])
  })

  it("refuses a priority above the limit on create as well", async () => {
    const response = await create({ ...validRule, priority: 1_000_001 })
    expect(response.status).toBe(400)
    expect((await issuesOf(response)).map((issue) => (issue as { path: string }).path)).toEqual(["priority"])
  })
})

describe("IdP department rules need the Enterprise identity provider licence to change", () => {
  async function expectLicenceRefusal(response: Response): Promise<void> {
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe("license_required")
    expect(body.error.details).toEqual({ requirement: "feature", feature: "oidcSso" })
  }

  beforeEach(() => {
    licence.tier = "community"
  })

  it("refuses to create a rule under a Community licence and writes nothing", async () => {
    await expectLicenceRefusal(await create(validRule))
    expect(fake.writes).toEqual([])
    expect(audited).toEqual([])
    expect(licence.checks).toEqual(["oidcSso"])
  })

  it("refuses to change a rule under a Community licence and writes nothing", async () => {
    await expectLicenceRefusal(await update(HOME_RULE_ID, { enabled: false }))
    expect(fake.writes).toEqual([])
    expect(audited).toEqual([])
  })

  it("refuses to delete a rule under a Community licence and writes nothing", async () => {
    await expectLicenceRefusal(await remove(HOME_RULE_ID))
    expect(fake.writes).toEqual([])
    expect(audited).toEqual([])
  })

  it("still lists and reads rules under a Community licence", async () => {
    expect((await list()).status).toBe(200)
    expect((await read(HOME_RULE_ID)).status).toBe(200)
    expect(licence.checks).toEqual([])
  })

  it("answers 401 to an anonymous caller before the licence is checked", async () => {
    access.signOut()
    expect((await create(validRule)).status).toBe(401)
    expect((await update(HOME_RULE_ID, { enabled: false })).status).toBe(401)
    expect((await remove(HOME_RULE_ID)).status).toBe(401)
    expect(licence.checks).toEqual([])
  })

  it("answers 403 forbidden to a member without manage_departments before the licence is checked", async () => {
    access.signIn(principal({ flags: { view_configuration: true } }))
    const response = await create(validRule)
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).not.toBe("license_required")
    expect(licence.checks).toEqual([])
  })

  it("checks the identity provider licence on every write under an Enterprise licence", async () => {
    licence.tier = "enterprise"
    expect((await update(HOME_RULE_ID, { priority: 3 })).status).toBe(200)
    expect((await remove(HOME_RULE_ID)).status).toBe(204)
    expect(licence.checks).toEqual(["oidcSso", "oidcSso"])
  })
})
