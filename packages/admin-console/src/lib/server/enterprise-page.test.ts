import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isHttpError } from "@sveltejs/kit"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "22220000-0000-4000-8000-000000000002"

const state = {
  authenticated: true,
  licenceFailure: null as Error | null,
  editionInstalled: true,
  checkedFeatures: [] as string[],
  checkedTenants: [] as string[],
  permitted: true,
  delegated: false,
  checkedPermissions: [] as string[][],
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication required")
    if (!state.editionInstalled) throw new EnterpriseEditionRequired()
    return { tenantId: TENANT, userId: "user-1", email: "user@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async (request: Request, permissions: readonly string[]) => {
    if (!state.authenticated) throw new ApiError(401, "Authentication required")
    if (!state.editionInstalled) throw new EnterpriseEditionRequired()
    state.checkedPermissions.push([...permissions])
    if (!state.permitted) throw new ApiError(403, "Insufficient permissions")
    const auth = { tenantId: TENANT, userId: "user-1", email: "user@example.test", roles: [], session: null }
    return state.delegated ? { ...auth, delegation: { botHostId: "bot-host-1" } } : auth
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (tenantId: string, feature: string) => {
    state.checkedTenants.push(tenantId)
    state.checkedFeatures.push(feature)
    if (state.licenceFailure) throw state.licenceFailure
    return { features: {} }
  },
}))

const { requireEnterprisePage } = await import("./enterprise-page.ts")

const event = () => ({ request: new Request("http://localhost/shadow-ai") })

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => null,
    (error: unknown) => error,
  )
}

beforeEach(() => {
  state.authenticated = true
  state.licenceFailure = null
  state.editionInstalled = true
  state.checkedFeatures = []
  state.checkedTenants = []
  state.permitted = true
  state.delegated = false
  state.checkedPermissions = []
})

describe("requireEnterprisePage", () => {
  it("returns available access when the caller is signed in and licensed", async () => {
    expect(await requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"])).toEqual({ access: "available" })
    expect(state.checkedPermissions).toEqual([["viewShadowAi"]])
    expect(state.checkedFeatures).toEqual(["shadowAi"])
    expect(state.checkedTenants).toEqual([TENANT])
  })

  it("answers 401 before checking the licence when the caller is not signed in", async () => {
    state.authenticated = false
    const error = await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))
    expect(isHttpError(error, 401)).toBe(true)
    expect(state.checkedFeatures).toEqual([])
  })

  it("answers the licence 403 with the licence code and the access state", async () => {
    const message = featureAccessMessage("needs_enterprise") ?? ""
    state.licenceFailure = new ApiError(403, message)
    const error = await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))
    expect(isHttpError(error, 403)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body).toEqual({
      status: 403,
      message,
      code: "license_required",
      requirement: "feature",
      access: "needs_enterprise",
    })
  })

  it("reports a stale licence as unavailable access", async () => {
    const message = featureAccessMessage("unavailable") ?? ""
    state.licenceFailure = new ApiError(403, message)
    const error = await caught(() => requireEnterprisePage(event(), "auditTrail", ["viewAuditTrail"]))
    if (!isHttpError(error)) throw new Error("expected an HTTP error")
    expect(error.body.access).toBe("unavailable")
  })

  it("answers 403 license_required without naming a path", async () => {
    state.editionInstalled = false
    const error = await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))
    expect(isHttpError(error, 403)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body.code).toBe("license_required")
    expect(error.body.requirement).toBe("edition")
    expect(error.body.message).not.toMatch(/node_modules|[\/]src[\/]|ee[\/]/)
  })

  it("carries the page's feature label on the edition and licence refusals", async () => {
    state.editionInstalled = false
    const edition = await caught(() => requireEnterprisePage(event(), "observabilityLogs", ["view"], "Service Logs"))
    if (!isHttpError(edition)) throw new Error("expected an HTTP error")
    expect(edition.body.featureLabel).toBe("Service Logs")
    state.editionInstalled = true
    state.licenceFailure = new ApiError(403, featureAccessMessage("needs_enterprise") ?? "")
    const licence = await caught(() => requireEnterprisePage(event(), "observabilityAlerts", ["view"], "Alerts"))
    if (!isHttpError(licence)) throw new Error("expected an HTTP error")
    expect(licence.body.featureLabel).toBe("Alerts")
  })

  it("omits the feature label when the page supplies none", async () => {
    state.editionInstalled = false
    const error = await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))
    if (!isHttpError(error)) throw new Error("expected an HTTP error")
    expect("featureLabel" in error.body).toBe(false)
  })

  it("answers 403 for a signed-in caller without the page permission, before checking the licence", async () => {
    state.permitted = false
    const error = await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))
    expect(isHttpError(error, 403)).toBe(true)
    expect(state.checkedFeatures).toEqual([])
  })

  it("answers 401 to a delegated session, as the API's requireRole does, before checking the licence", async () => {
    state.delegated = true
    const error = await caught(() => requireEnterprisePage(event(), "basicSecretScanning", ["admin"]))
    expect(isHttpError(error, 401)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body.message).toBe("Authentication failed")
    expect(state.checkedFeatures).toEqual([])
  })

  it("passes client API failures through with their status and code", async () => {
    state.licenceFailure = new ApiError(409, "Licence is being refreshed", "license_refreshing")
    const error = await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))
    expect(isHttpError(error, 409)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body).toEqual({ status: 409, message: "Licence is being refreshed", code: "license_refreshing" })
  })

  it("rethrows server API failures unchanged so the generic error handler hides their message", async () => {
    const failure = new ApiError(503, "License service unavailable", "license_unavailable")
    state.licenceFailure = failure
    expect(await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))).toBe(failure)
  })

  it("rethrows unexpected failures unchanged", async () => {
    const failure = new TypeError("boom")
    state.licenceFailure = failure
    expect(await caught(() => requireEnterprisePage(event(), "shadowAi", ["viewShadowAi"]))).toBe(failure)
  })
})
