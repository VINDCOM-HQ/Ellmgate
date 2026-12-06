import { describe, expect, it, mock, beforeEach } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "aaaaaaaa-0000-4000-8000-0000000000aa"

const state: { licensed: boolean; serviceOk: boolean; row: Record<string, unknown> | undefined } = {
  licensed: true,
  serviceOk: true,
  row: undefined,
}

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (_request: Request) => {
    if (!state.serviceOk) throw new ApiError(401, "Unauthorized")
  },
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT,
}))

import * as __actualLicense from "#lib/server/license-features.ts"
mock.module("#lib/server/license-features.ts", () => ({
  ...__actualLicense,
  getEffectiveLicenseContext: async () => ({}),
  hasLicenseFeature: () => state.licensed,
}))

const callerOverrides: { list: unknown[]; calls: number } = { list: [], calls: 0 }
import * as __actualOverrides from "#lib/server/advisor-role-overrides.ts"
mock.module("#lib/server/advisor-role-overrides.ts", () => ({
  ...__actualOverrides,
  loadCallerRolePermissions: async () => {
    callerOverrides.calls += 1
    return callerOverrides.list
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => ({ catch: async () => (state.row ? [state.row] : []) }),
        }),
      }),
    }),
  }),
}))

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function call(): Promise<Response> {
  const request = new Request(`http://localhost/internal/v1/gateway/advisor-config`, {
    headers: { authorization: "Bearer gateway-token" },
  })
  return Promise.resolve(GET({ request, params: {} } as unknown as GetEvent))
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "c1000000-0000-4000-8000-000000000001",
    tenantId: TENANT,
    enabled: true,
    sensitivity: "strict",
    checkCategories: ["security_risks"],
    safeCommandCategories: [],
    model: null,
    maxTokens: 200,
    highRiskTools: ["deploy_prod", "mcp:infra.drop_db"],
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

describe("GET /internal/v1/gateway/advisor-config", () => {
  beforeEach(() => {
    state.licensed = true
    state.serviceOk = true
    state.row = undefined
    callerOverrides.list = []
    callerOverrides.calls = 0
  })

  it("applies the calling person's role overrides to the tenant config", async () => {
    state.row = row({ sensitivity: "strict" })
    callerOverrides.list = [{ advisorPolicy: { sensitivity: "permissive" } }]
    const body = (await (await call()).json()) as { data: { sensitivity: string; highRiskTools: string[] } }
    expect(body.data.sensitivity).toBe("permissive")
    expect(body.data.highRiskTools).toEqual(["deploy_prod", "mcp:infra.drop_db"])
  })

  it("does not look up roles when the Advisor is not licensed", async () => {
    state.licensed = false
    callerOverrides.list = [{ advisorPolicy: { sensitivity: "permissive" } }]
    const body = (await (await call()).json()) as { data: { enabled: boolean; sensitivity: string } }
    expect(body.data.enabled).toBe(false)
    expect(callerOverrides.calls).toBe(0)
  })

  it("rejects callers without the gateway service token", async () => {
    state.serviceOk = false
    expect((await call()).status).toBe(401)
  })

  it("delivers stored extra tools to the gateway as highRiskTools", async () => {
    state.row = row()
    const body = ((await (await call()).json()) as { data: { highRiskTools: string[] } }).data
    expect(body.highRiskTools).toEqual(["deploy_prod", "mcp:infra.drop_db"])
  })

  it("drops a corrupt stored list rather than forwarding it", async () => {
    state.row = row({ highRiskTools: ["bad tool name"] })
    const body = ((await (await call()).json()) as { data: { highRiskTools: string[] } }).data
    expect(body.highRiskTools).toEqual([])
  })

  it("sends an empty list when no config row exists", async () => {
    const body = ((await (await call()).json()) as { data: { highRiskTools: string[] } }).data
    expect(body.highRiskTools).toEqual([])
  })

  it("sends an empty list when the advisor feature is not licensed", async () => {
    state.licensed = false
    state.row = row()
    const body = ((await (await call()).json()) as { data: { enabled: boolean; highRiskTools: string[] } }).data
    expect(body.enabled).toBe(false)
    expect(body.highRiskTools).toEqual([])
  })
})
