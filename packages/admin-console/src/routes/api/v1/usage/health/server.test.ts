import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

let allowed: string[] | null = null
let permitted = true
let anonymous = false
const healthTenants: string[] = []
let dbQueries = 0
let metricScope: string[] | null = null
mock.module("#lib/server/metric-rollup.ts", () => ({
  queryGatewayChatHealth: async (tenant: string, _from: Date, _to: Date, scope: string[] | null) => {
    healthTenants.push(tenant)
    metricScope = scope
    return {
      total: 10,
      errors: 1,
      cancelled: 2,
      policyDenied: 1,
      quotaExceeded: 1,
      success: 5,
      unknown: 0,
      complete: true,
      errorRate: 10,
    }
  },
}))
mock.module("#lib/server/metric-collector.ts", () => ({ metricCollectionHealth: () => ({ failedSamples: 0 }) }))
mock.module("#lib/server/application-log-sink.ts", () => ({ applicationLogHealth: () => ({ dropped: 0 }) }))
mock.module("#lib/server/enterprise/loaders/operational-telemetry.ts", () => ({
  loadOptionalOperationalTelemetry: async () => null,
}))
mock.module("#lib/server/siem-export-queue.ts", () => ({
  siemExportHealth: async () => ({ pending: 2, retentionLost: 1, oldestPendingAt: null }),
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async () => {
    if (anonymous) throw new ApiError(401, "Unauthorized")
    if (!permitted) throw new ApiError(403, "Insufficient permissions")
    return { tenantId: "a0000000-0000-4000-8000-000000000001", userId: "u", roles: [] }
  },
  resolveAllowedDepartmentIds: async () => allowed,
}))

function chain(rows: unknown[]) {
  const builder: Record<string, unknown> = {
    from: () => builder,
    where: () => builder,
    groupBy: () => Promise.resolve(rows),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve),
  }
  return builder
}

mock.module("#db", () => ({
  db: () => ({
    select: () => {
      dbQueries += 1
      return chain([{ avgLatencyMs: 120, action: "gateway.chat.completed", count: 4 }])
    },
  }),
}))

const { GET } = await import("./+server")

function call(query = "from=2026-10-01&to=2026-10-06") {
  const url = `http://localhost/api/v1/usage/health?${query}`
  return GET({ request: new Request(url), url: new URL(url) } as never)
}

describe("GET /api/v1/usage/health", () => {
  beforeEach(() => {
    allowed = null
    permitted = true
    dbQueries = 0
  })

  it("returns 403 without a usage view permission", async () => {
    permitted = false
    expect((await call()).status).toBe(403)
  })

  it("returns 400 for a reversed range or one longer than 366 days", async () => {
    for (const query of ["from=2026-10-31&to=2026-10-01", "from=2025-01-01&to=2026-01-02"]) {
      const response = await call(query)
      expect(response.status).toBe(400)
      expect((await response.json()).error.details.issues.map((issue: { path: string }) => issue.path)).toContain("to")
    }
  })

  it("returns 400 for malformed dates instead of 500", async () => {
    expect((await call("from=yesterday&to=today")).status).toBe(400)
  })

  it("returns an empty summary without querying when the department scope is empty", async () => {
    allowed = []
    const res = await call()
    expect(res.status).toBe(200)
    expect(dbQueries).toBe(0)
  })

  it("queries tenant-wide data for tenant-wide viewers", async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(dbQueries).toBe(1)
    const body = await res.json()
    expect(body.data.errorRatePercent).toBe(10)
    expect(body.data.gatewayChat.policyDenied).toBe(1)
    expect(body.data.gatewayChat.cancelled).toBe(2)
    expect(body.data.siem).toMatchObject({ pending: 2, retentionLost: 1 })
  })

  it("reports collector export as not configured when the Enterprise module is absent", async () => {
    const previous = process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "https://collector.example/otel"
    try {
      const body = await (await call()).json()
      expect(body.data.export).toEqual({ configured: false, configurationFailures: 0 })
    } finally {
      if (previous === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT
      else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previous
    }
  })

  it("uses Community metrics with trusted department scope independently of audit licensing", async () => {
    allowed = ["department-a"]
    const res = await call()
    expect(res.status).toBe(200)
    expect(metricScope).toEqual(["department-a"])
    const body = await res.json()
    expect(body.data.source).toBe("operational_metrics")
    expect(body.data.siem).toBeUndefined()
  })
})

describe("GET /api/v1/usage/health access", () => {
  beforeEach(() => {
    allowed = null
    permitted = true
    anonymous = false
    dbQueries = 0
    healthTenants.length = 0
  })

  it("answers 401 without a session and runs no query", async () => {
    anonymous = true
    expect((await call()).status).toBe(401)
    expect(dbQueries).toBe(0)
    expect(healthTenants).toEqual([])
  })

  it("reads gateway health for the caller's tenant, ignoring a foreign tenant id", async () => {
    const response = await call("from=2026-10-01&to=2026-10-06&tenantId=f9000000-0000-4000-8000-000000000009")
    expect(response.status).toBe(200)
    expect(healthTenants).toEqual(["a0000000-0000-4000-8000-000000000001"])
  })
})
