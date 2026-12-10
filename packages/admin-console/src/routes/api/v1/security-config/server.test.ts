import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import type {
  SecurityConfigUpdateInput,
  SecurityPoliciesConsoleModule,
} from "@vindcom/platform-core/enterprise-contracts/security-policies"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({}) }))

import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"

type AuthOutcome = "admin" | "unauthenticated" | "forbidden"

let authOutcome: AuthOutcome = "admin"
let features: License.Features = License.DEFAULT_FEATURES.enterprise
let editionPresent = true
const reads: string[] = []
const updates: SecurityConfigUpdateInput[] = []
const audits: unknown[] = []

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({ tenantId: TENANT, userId: "u" }),
  requireRole: async () => {
    if (authOutcome === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authOutcome === "forbidden") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "u" }
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features }),
  requireLicenseFeature: async (_tenantId: string, feature: License.FeatureFlagKey) => {
    if (!License.hasFeature(features, feature)) {
      throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
    }
    return { features }
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: unknown) => {
    audits.push(options)
  },
}))

const fakeModule: Pick<SecurityPoliciesConsoleModule, "getConfig" | "updateConfig"> = {
  getConfig: async ({ tenantId }) => {
    reads.push(tenantId)
    return { enabled: true }
  },
  updateConfig: async (input) => {
    updates.push(input)
    await input.audit({
      resource: "security_config",
      action: "security_config.update",
      details: {
        before: { enabled: true, siemExportWebhookUrl: null },
        after: { enabled: input.update.enabled ?? true, siemExportWebhookUrl: "https://siem.example/in" },
        changed: ["enabled", "siemExportWebhookUrl"],
      },
    })
    return { enabled: input.update.enabled ?? true }
  },
}

const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadSecurityPolicies: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return fakeModule
  },
}))

const { GET, PATCH } = await import("./+server")

function get() {
  return GET({ request: new Request("http://localhost/api/v1/security-config") } as never)
}

function put(body: unknown) {
  return PATCH({
    request: new Request("http://localhost/api/v1/security-config", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never)
}

beforeEach(() => {
  authOutcome = "admin"
  features = License.DEFAULT_FEATURES.enterprise
  editionPresent = true
  reads.length = 0
  updates.length = 0
  audits.length = 0
})

describe("the security configuration shell", () => {
  it("returns 401 to an unauthenticated caller before any licence or edition check", async () => {
    authOutcome = "unauthenticated"
    features = License.DEFAULT_FEATURES.community
    editionPresent = false
    expect((await get()).status).toBe(401)
    expect((await put({ enabled: true })).status).toBe(401)
  })

  it("returns 403 to a caller without the admin role", async () => {
    authOutcome = "forbidden"
    expect((await get()).status).toBe(403)
    expect((await put({ enabled: true })).status).toBe(403)
    expect(reads).toEqual([])
    expect(updates).toEqual([])
  })

  it("returns the licence 403 to a Community tenant and never reaches the module", async () => {
    features = License.DEFAULT_FEATURES.community
    const read = await get()
    expect(read.status).toBe(403)
    expect((await read.json()).error.code).toBe("license_required")
    expect((await put({ enabled: true })).status).toBe(403)
    expect(reads).toEqual([])
    expect(updates).toEqual([])
    expect(audits).toEqual([])
  })

  it("returns 403 license_required on read and write when the Enterprise module is absent", async () => {
    editionPresent = false
    const read = await get()
    expect(read.status).toBe(403)
    expect((await read.json()).error.code).toBe("license_required")
    const write = await put({ enabled: true })
    expect(write.status).toBe(403)
    expect((await write.json()).error.code).toBe("license_required")
    expect(audits).toEqual([])
  })

  it("answers the edition 403 before validating the body when the module is absent", async () => {
    editionPresent = false
    const response = await put({ redactToolOutputSecrets: "true" })
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
  })

  it("delegates a licensed read to the module for the caller's tenant", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ enabled: true })
    expect(reads).toEqual([TENANT])
  })

  it("validates the body and hands the module the licence, the update and an audit sink", async () => {
    expect((await put({ redactToolOutputSecrets: "true" })).status).toBe(400)
    expect(updates).toEqual([])

    const response = await put({ enabled: false })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ enabled: false })
    expect(updates[0]?.tenantId).toBe(TENANT)
    expect(updates[0]?.update).toEqual({ enabled: false })
    expect(updates[0]?.licence.features).toEqual(License.DEFAULT_FEATURES.enterprise)
    expect(audits).toEqual([
      expect.objectContaining({
        resource: "security_config",
        action: "security_config.update",
        forceLog: true,
        details: {
          change: { v: 1, fields: ["enabled", "siemExportWebhookUrl"], masked: ["siemExportWebhookUrl"] },
        },
      }),
    ])
    expect(JSON.stringify(audits)).not.toContain("siem.example")
  })
})

describe("the security configuration tenant boundary", () => {
  it("requires a CSRF token for PATCH", () => {
    expect(requiresCsrfCheck("/api/v1/security-config", "PATCH")).toBe(true)
  })

  it("writes the caller's tenant and drops a foreign tenant id from the body", async () => {
    const response = await put({ enabled: true, tenantId: "f9000000-0000-4000-8000-000000000009" })
    expect(response.status).toBe(200)
    expect(updates.map((entry) => entry.tenantId)).toEqual([TENANT])
    expect(updates[0]?.update).toEqual({ enabled: true })
  })
})
