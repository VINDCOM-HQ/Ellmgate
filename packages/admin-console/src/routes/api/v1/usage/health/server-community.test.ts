import { describe, expect, it, mock } from "bun:test"

mock.module("#lib/server/metric-rollup.ts", () => ({
  queryGatewayChatHealth: async () => ({
    total: 4,
    errors: 0,
    cancelled: 0,
    policyDenied: 0,
    quotaExceeded: 0,
    success: 4,
    unknown: 0,
    complete: true,
    errorRate: 0,
  }),
}))
mock.module("#lib/server/metric-collector.ts", () => ({ metricCollectionHealth: () => ({ failedSamples: 0 }) }))
mock.module("#lib/server/application-log-sink.ts", () => ({ applicationLogHealth: () => ({ dropped: 0 }) }))
mock.module("#lib/server/enterprise/loaders/operational-telemetry.ts", () => ({
  loadOptionalOperationalTelemetry: async () => null,
}))
mock.module("#lib/server/siem-export-queue.ts", () => ({
  siemExportHealth: async () => ({ pending: 0, retentionLost: 0, oldestPendingAt: null }),
}))
mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async () => ({ tenantId: "a0000000-0000-4000-8000-000000000001", userId: "u", roles: [] }),
  resolveAllowedDepartmentIds: async () => null,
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
  db: () => ({ select: () => chain([{ avgLatencyMs: 80, action: "gateway.chat.completed", count: 4 }]) }),
}))

const { GET } = await import("./+server")

describe("GET /api/v1/usage/health in Community", () => {
  it("answers from the Community metric pipeline with every Enterprise module absent", async () => {
    const url = "http://localhost/api/v1/usage/health?from=2026-10-01&to=2026-10-06"
    const response = await GET({ request: new Request(url), url: new URL(url) } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data).toBeDefined()
  })
})
