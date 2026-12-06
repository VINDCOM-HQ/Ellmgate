import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { DlpEventListQuery } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "d1000000-0000-4000-8000-000000000001"
let authMode: "admin" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const featuresChecked: string[] = []
const queries: DlpEventListQuery[] = []
const EVENT = (id: string, position: string) => ({
  position,
  record: {
    id,
    tenantId: TENANT,
    occurredAt: new Date(position),
    surface: "gateway",
    category: "pii",
    action: "redact",
    matchCount: 1,
    detail: {},
    actorId: null,
    integrationKeyId: null,
    requestId: null,
    sessionId: null,
  },
})
let stored = [
  EVENT("e1000000-0000-4000-8000-000000000001", "2026-11-02T00:00:00.000002Z"),
  EVENT("e2000000-0000-4000-8000-000000000002", "2026-11-01T00:00:00.000001Z"),
]

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "subject-1" }
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    featuresChecked.push(feature)
    if (!licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
}))
const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadSecurityPolicies: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      listDlpEvents: async (query: DlpEventListQuery) => {
        queries.push(query)
        return stored.filter((row) => !query.before || row.position < query.before.position).slice(0, query.limit)
      },
    }
  },
}))

const { GET } = await import("./+server")

const browse = (search = "") =>
  GET({
    request: new Request(`http://localhost/api/v1/dlp-events${search}`),
    url: new URL(`http://localhost/api/v1/dlp-events${search}`),
  } as never)

describe("GET /api/v1/dlp-events", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    featuresChecked.length = 0
    queries.length = 0
  })

  it("returns the licence 403 without dataProtection and reads nothing", async () => {
    licensed = false
    const response = await browse()
    expect(response.status).toBe(403)
    expect(featuresChecked).toEqual(["dataProtection"])
    expect(queries).toEqual([])
  })

  it("checks authentication before the licence", async () => {
    authMode = "anonymous"
    licensed = false
    expect((await browse()).status).toBe(401)
    expect(featuresChecked).toEqual([])
  })

  it("returns 403 license_required when the Enterprise module is absent", async () => {
    editionPresent = false
    const response = await browse("?days=abc")
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
    expect(queries).toEqual([])
  })

  it("reads the caller's tenant with the default window when licensed", async () => {
    const response = await browse()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(queries).toEqual([{ tenantId: TENANT, days: 30, limit: 201, category: null, before: null }])
    const body = await response.json()
    expect(body.nextCursor).toBeNull()
    expect(body.data.map((event: { id: string }) => event.id)).toEqual([
      "e1000000-0000-4000-8000-000000000001",
      "e2000000-0000-4000-8000-000000000002",
    ])
  })

  it("passes a valid category and window", async () => {
    expect((await browse("?category=pii&limit=500&days=7")).status).toBe(200)
    expect(queries).toEqual([{ tenantId: TENANT, days: 7, limit: 501, category: "pii", before: null }])
  })

  it("pages by cursor from the last event returned", async () => {
    const first = await (await browse("?limit=1")).json()
    expect(first.data).toHaveLength(1)
    const second = await (await browse(`?limit=1&cursor=${first.nextCursor}`)).json()
    expect(queries.at(-1)?.before).toEqual({
      position: "2026-11-02T00:00:00.000002Z",
      id: "e1000000-0000-4000-8000-000000000001",
    })
    expect(second.data.map((event: { id: string }) => event.id)).toEqual(["e2000000-0000-4000-8000-000000000002"])
    expect(second.nextCursor).toBeNull()
  })

  it.each(["abc", "0", "-5", "1.5", "501", "?offset=1"])(
    "rejects the limit %p with 400 and reads nothing",
    async (limit) => {
      const response = await browse(limit.startsWith("?") ? limit : `?limit=${encodeURIComponent(limit)}`)
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe("invalid_request")
      expect(queries).toEqual([])
    },
  )

  it("rejects an unknown category and an out of range window with 400", async () => {
    expect((await browse("?category=other")).status).toBe(400)
    expect((await browse("?days=401")).status).toBe(400)
    expect((await browse("?days=1e2")).status).toBe(400)
    expect(queries).toEqual([])
  })
})
