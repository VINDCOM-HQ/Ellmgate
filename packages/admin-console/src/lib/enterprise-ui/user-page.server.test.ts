import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isHttpError } from "@sveltejs/kit"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "66660000-0000-4000-8000-000000000006"

const state = {
  authenticated: true,
  delegated: false,
  delegationReturned: false,
  editionInstalled: true,
  licenceFailure: null as Error | null,
  checkedFeatures: [] as string[],
  checkedTenants: [] as string[],
  checkedPermissions: [] as string[][],
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication required")
    if (state.delegated) throw new ApiError(401, "Authentication failed")
    if (!state.editionInstalled) throw new EnterpriseEditionRequired()
    const auth = { tenantId: TENANT, userId: "user-1", email: "staff@example.test", roles: [], session: null }
    return state.delegationReturned ? { ...auth, delegation: { botHostId: "bot-host-1" } } : auth
  },
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async (_request: Request, permissions: readonly string[]) => {
    state.checkedPermissions.push([...permissions])
    throw new ApiError(403, "Insufficient permissions")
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

const { requireEnterpriseUserPage } = await import("./user-page.server.ts")

const event = () => ({ request: new Request("http://localhost/account/connections") })

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => null,
    (error: unknown) => error,
  )
}

beforeEach(() => {
  state.authenticated = true
  state.delegated = false
  state.delegationReturned = false
  state.editionInstalled = true
  state.licenceFailure = null
  state.checkedFeatures = []
  state.checkedTenants = []
  state.checkedPermissions = []
})

describe("requireEnterpriseUserPage", () => {
  it("returns available access for any signed-in licensed user without a permission check", async () => {
    expect(await requireEnterpriseUserPage(event(), "botHosts")).toEqual({ access: "available" })
    expect(state.checkedPermissions).toEqual([])
    expect(state.checkedFeatures).toEqual(["botHosts"])
    expect(state.checkedTenants).toEqual([TENANT])
  })

  it("answers 401 before checking the licence when the caller is not signed in", async () => {
    state.authenticated = false
    const error = await caught(() => requireEnterpriseUserPage(event(), "botHosts"))
    expect(isHttpError(error, 401)).toBe(true)
    expect(state.checkedFeatures).toEqual([])
  })

  it("answers 401 to a delegated session before checking the licence", async () => {
    state.delegated = true
    const error = await caught(() => requireEnterpriseUserPage(event(), "botHosts"))
    expect(isHttpError(error, 401)).toBe(true)
    expect(state.checkedFeatures).toEqual([])
  })

  it("answers 401 when the auth context carries a delegation, before checking the licence", async () => {
    state.delegationReturned = true
    const error = await caught(() => requireEnterpriseUserPage(event(), "botHosts"))
    expect(isHttpError(error, 401)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body.message).toBe("Authentication failed")
    expect(state.checkedFeatures).toEqual([])
  })

  it("answers the licence 403 with the licence code, access state and feature label", async () => {
    const message = featureAccessMessage("needs_enterprise") ?? ""
    state.licenceFailure = new ApiError(403, message)
    const error = await caught(() => requireEnterpriseUserPage(event(), "botHosts", "Connected accounts"))
    expect(isHttpError(error, 403)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body).toEqual({
      status: 403,
      message,
      code: "license_required",
      requirement: "feature",
      access: "needs_enterprise",
      featureLabel: "Connected accounts",
    })
  })

  it("answers 403 license_required when the Enterprise edition is absent", async () => {
    state.editionInstalled = false
    const error = await caught(() => requireEnterpriseUserPage(event(), "botHosts"))
    expect(isHttpError(error, 403)).toBe(true)
    if (!isHttpError(error)) return
    expect(error.body.code).toBe("license_required")
  })

  it("rethrows unexpected failures unchanged", async () => {
    const failure = new TypeError("boom")
    state.licenceFailure = failure
    expect(await caught(() => requireEnterpriseUserPage(event(), "botHosts"))).toBe(failure)
  })
})
