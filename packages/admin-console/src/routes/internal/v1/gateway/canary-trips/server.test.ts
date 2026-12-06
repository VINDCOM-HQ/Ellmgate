import { beforeEach, describe, expect, it, mock } from "bun:test"
import type {
  CanaryNotifyHost,
  CanaryTripInput,
  CanaryTripNotice,
  CanaryTokenView,
  DlpEventInput,
} from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { License } from "@vindcom/platform-core/schemas/license"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"

const TENANT = "d2000000-0000-4000-8000-000000000002"
const DIGEST = "a".repeat(64)
let serviceAuthorised = true
let features: License.Features = License.DEFAULT_FEATURES.enterprise
let editionPresent = true
const trips: CanaryTripInput[] = []
const dlpEvents: DlpEventInput[] = []
const audits: unknown[] = []
const notices: CanaryTripNotice[] = []
let notifyFails = false

const matchedToken: CanaryTokenView = {
  id: "c0000000-0000-4000-8000-000000000001",
  kind: "system",
  label: "System context",
  status: "active",
  createdAt: "2026-11-01T00:00:00.000Z",
  retiredAt: null,
  lastTrippedAt: "2026-11-28T00:00:00.000Z",
  tripCount: 1,
}

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!serviceAuthorised) throw new ApiError(401, "unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => TENANT }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features }),
  requireLicenseFeature: async (_tenantId: string, feature: License.FeatureFlagKey) => {
    if (!License.hasFeature(features, feature)) throw new ApiError(403, "This feature requires an Enterprise license.")
    return { features }
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }))
mock.module("#lib/server/audit.ts", () => ({
  auditLogCanaryTrip: async (entry: unknown) => {
    audits.push(entry)
  },
}))
const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadSecurityPolicies: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      recordCanaryTrip: async (input: CanaryTripInput) => {
        trips.push(input)
        return { matched: [matchedToken] }
      },
      recordDlpEvent: async (input: DlpEventInput) => {
        dlpEvents.push(input)
      },
      notifyCanaryTrip: async (notice: CanaryTripNotice, host: CanaryNotifyHost) => {
        if (typeof host.sealer.open !== "function") throw new Error("notify host missing")
        if (typeof host.mail.send !== "function" || typeof host.mail.claim !== "function") {
          throw new Error("notify mail host missing")
        }
        if (notifyFails) throw new Error("settings unavailable")
        notices.push(notice)
      },
    }
  },
}))

const { POST } = await import("./+server")

const trip = { surface: "assistant_reply", action: "alert", digests: [DIGEST], matchCount: 1 }

const post = (body: unknown = trip, key: string | null = freshIdempotencyKey()) =>
  POST({
    request: new Request("http://localhost/internal/v1/gateway/canary-trips", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) },
      body: JSON.stringify(body),
    }),
  } as never)

describe("POST /internal/v1/gateway/canary-trips", () => {
  beforeEach(() => {
    serviceAuthorised = true
    features = License.DEFAULT_FEATURES.enterprise
    editionPresent = true
    trips.length = 0
    dlpEvents.length = 0
    audits.length = 0
  })

  it("rejects an unauthenticated caller", async () => {
    serviceAuthorised = false
    expect((await post()).status).toBe(401)
    expect(trips).toEqual([])
  })

  it("refuses without security policies and records nothing", async () => {
    features = License.DEFAULT_FEATURES.community
    expect((await post()).status).toBe(403)
    expect(trips).toEqual([])
    expect(audits).toEqual([])
  })

  it("answers license_required when the Enterprise module is absent", async () => {
    editionPresent = false
    const response = await post()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
  })

  it("records the trip, writes a critical audit event and a canary DLP event", async () => {
    const response = await post()
    expect(response.status).toBe(202)
    expect((await response.json()).data).toEqual({ accepted: 1, matched: 1 })
    expect(trips).toEqual([
      {
        tenantId: TENANT,
        surface: "assistant_reply",
        action: "alert",
        digests: [DIGEST],
        matchCount: 1,
        actorId: null,
        integrationKeyId: null,
        requestId: null,
        sessionId: null,
      },
    ])
    expect(audits).toHaveLength(1)
    expect(JSON.stringify(audits)).toContain("System context")
    expect(dlpEvents).toEqual([
      expect.objectContaining({
        tenantId: TENANT,
        surface: "assistant_reply",
        category: "canary_token",
        action: "observe",
        matchCount: 1,
        matchedKinds: ["system"],
      }),
    ])
  })

  it("records a block as a block", async () => {
    await post({ ...trip, action: "block" })
    expect(dlpEvents[0]?.action).toBe("block")
  })

  it("still audits a trip without dataProtection but records no DLP event", async () => {
    features = { ...License.DEFAULT_FEATURES.enterprise, dataProtection: false }
    expect((await post()).status).toBe(202)
    expect(audits).toHaveLength(1)
    expect(dlpEvents).toEqual([])
  })

  it("rejects anything that is not a digest, so no token value can be posted", async () => {
    expect((await post({ ...trip, digests: ["egc_abcdefghijklmnopqrstuvwxyz"] })).status).toBe(400)
    expect(trips).toEqual([])
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/canary-trips",
  (key) => post(trip, key),
  (key) => post({ ...trip, matchCount: 2 }, key),
  () => trips.length,
)

describe("POST /internal/v1/gateway/canary-trips notifications", () => {
  beforeEach(() => {
    serviceAuthorised = true
    features = License.DEFAULT_FEATURES.enterprise
    editionPresent = true
    notifyFails = false
    trips.length = 0
    audits.length = 0
    notices.length = 0
  })

  it("hands every recorded trip to the notifications with the matched tokens and no digest", async () => {
    const response = await post({ ...trip, requestId: "f1000000-0000-4000-8000-000000000009" })
    expect(response.status).toBe(202)
    expect(notices).toEqual([
      {
        tenantId: TENANT,
        surface: "assistant_reply",
        action: "alert",
        matchCount: 1,
        tokens: [matchedToken],
        requestId: "f1000000-0000-4000-8000-000000000009",
        sessionId: null,
      },
    ])
    expect(JSON.stringify(notices)).not.toContain(DIGEST)
  })

  it("still records and audits the trip when the notifications cannot start", async () => {
    notifyFails = true
    expect((await post()).status).toBe(202)
    expect(trips).toHaveLength(1)
    expect(audits).toHaveLength(1)
  })

  it("never notifies for an unauthenticated caller", async () => {
    serviceAuthorised = false
    expect((await post()).status).toBe(401)
    expect(notices).toEqual([])
  })
})
