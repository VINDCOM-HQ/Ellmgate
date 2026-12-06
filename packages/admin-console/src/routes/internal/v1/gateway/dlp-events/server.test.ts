import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { DlpEventInput } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"

const TENANT = "d2000000-0000-4000-8000-000000000002"
let serviceAuthorised = true
let licensed = true
let editionPresent = true
const featuresChecked: Array<{ tenantId: string; feature: string }> = []
const recorded: DlpEventInput[] = []

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!serviceAuthorised) throw new ApiError(401, "unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => TENANT }))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (tenantId: string, feature: string) => {
    featuresChecked.push({ tenantId, feature })
    if (!licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }))
const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadSecurityPolicies: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      recordDlpEvent: async (input: DlpEventInput) => {
        recorded.push(input)
      },
    }
  },
}))

const { POST } = await import("./+server")

const record = {
  surface: "chat",
  category: "pii",
  action: "redact",
  matchCount: 2,
}

const post = (body: unknown = record, key: string | null = freshIdempotencyKey()) =>
  POST({
    request: new Request("http://localhost/internal/v1/gateway/dlp-events", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) },
      body: JSON.stringify(body),
    }),
  } as never)

describe("POST /internal/v1/gateway/dlp-events", () => {
  beforeEach(() => {
    serviceAuthorised = true
    licensed = true
    editionPresent = true
    featuresChecked.length = 0
    recorded.length = 0
  })

  it("returns the licence 403 without dataProtection and records nothing", async () => {
    licensed = false
    const response = await post()
    expect(response.status).toBe(403)
    expect(featuresChecked).toEqual([{ tenantId: TENANT, feature: "dataProtection" }])
    expect(recorded).toEqual([])
  })

  it("rejects an unauthenticated caller before the licence check", async () => {
    serviceAuthorised = false
    licensed = false
    expect((await post()).status).toBe(401)
    expect(featuresChecked).toEqual([])
  })

  it("returns 403 license_required when the Enterprise module is absent", async () => {
    editionPresent = false
    const response = await post()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
    expect(featuresChecked).toEqual([])
    expect(recorded).toEqual([])
  })

  it("records the event for the bound deployment when licensed", async () => {
    const response = await post({ ...record, matchedKinds: ["email"] })
    expect(response.status).toBe(202)
    expect(recorded).toEqual([
      {
        tenantId: TENANT,
        surface: "chat",
        category: "pii",
        action: "redact",
        matchCount: 2,
        actorId: null,
        integrationKeyId: null,
        requestId: null,
        sessionId: null,
        matchedKinds: ["email"],
      },
    ])
  })

  it("accepts as many matched kinds as a tenant may configure custom patterns (100) and rejects 101", async () => {
    const kinds = (count: number) => Array.from({ length: count }, (_v, i) => `pattern-${i}`)
    expect((await post({ ...record, matchedKinds: kinds(100) })).status).toBe(202)
    expect(recorded).toHaveLength(1)
    expect((await post({ ...record, matchedKinds: kinds(101) })).status).toBe(400)
    expect(recorded).toHaveLength(1)
  })
  it("rejects a body tenant_id with 400 before the licence check", async () => {
    const response = await post({ ...record, tenant_id: "f9999999-9999-4999-8999-999999999999" })
    expect(response.status).toBe(400)
    expect(featuresChecked).toEqual([])
    expect(recorded).toEqual([])
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/dlp-events",
  (key) => post(record, key),
  (key) => post({ ...record, matchCount: 3 }, key),
  () => recorded.length,
)
