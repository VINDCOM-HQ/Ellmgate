import { afterAll, describe, expect, it, mock } from "bun:test"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const TENANT = "a0000000-0000-1000-8000-000000000001"
const KEY = "b0000000-0000-1000-8000-000000000002"
const AGENT = "c0000000-0000-1000-8000-000000000003"
let calls = 0
const seen: unknown[] = []

function tx() {
  const rows = [
    [{ id: KEY, agentRegistrationId: AGENT }],
    [{ total: "6", success: "4", errors: "1", cancelled: "1" }],
    [
      {
        inputTokens: "100",
        outputTokens: "25",
        reasoningTokens: "12",
        cacheReadTokens: "8",
        cacheWriteTokens: "3",
        estimatedCostMicroCents: "99",
        averageLatencyMs: null,
      },
    ],
    [
      {
        provider: "openai",
        model: "gpt-4o",
        requests: "2",
        inputTokens: "60",
        outputTokens: "10",
        estimatedCostMicroCents: "50",
      },
      {
        provider: "azure",
        model: "deploy",
        requests: "1",
        inputTokens: "40",
        outputTokens: "15",
        estimatedCostMicroCents: "49",
      },
    ],
  ]
  const builder: Record<string, unknown> = {
    from: () => builder,
    where: (condition: unknown) => {
      seen.push(condition)
      return builder
    },
    limit: () => builder,
    groupBy: () => builder,
    orderBy: () => builder,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve(rows[calls++] ?? [])),
  }
  return { select: () => builder }
}

mock.module("#db", () => ({
  withTenantDbTransaction: async (_tenant: string, fn: (value: ReturnType<typeof tx>) => Promise<unknown>) => fn(tx()),
}))
mock.module("#schema", () => ({
  integrationAccessKeyTable: { id: "id", tenantId: "tenant", agentRegistrationId: "agent" },
  auditTrailTable: {
    details: "details",
    tenantId: "tenant",
    resource: "resource",
    createdAt: "created",
    action: "action",
  },
  tokenUsageEventTable: {
    tenantId: "tenant",
    agentId: "agent",
    eventTime: "time",
    inputTokens: "input",
    outputTokens: "output",
    reasoningTokens: "reasoning",
    cacheReadTokens: "cacheRead",
    cacheWriteTokens: "cacheWrite",
    costMicroCents: "cost",
    latencyMs: "latency",
    provider: "provider",
    model: "model",
  },
}))

const { loadIntegrationKeyUsage } = await import("./integration-key-usage")

describe("loadIntegrationKeyUsage", () => {
  it("aggregates bounded key usage without double-counting breakdown tokens", async () => {
    calls = 0
    seen.length = 0
    const result = await loadIntegrationKeyUsage({
      tenantId: TENANT,
      keyId: KEY,
      days: 7,
      now: new Date("2026-01-08T00:00:00.000Z"),
    })
    expect(result.window.from).toBe("2026-01-01T00:00:00.000Z")
    expect(result.requests).toEqual({ total: 6, success: 4, errors: 1, cancelled: 1 })
    expect(result.tokens).toEqual({ input: 100, output: 25, reasoning: 12, cacheRead: 8, cacheWrite: 3, total: 125 })
    expect(result.averageLatencyMs).toBeNull()
    expect(result.models).toEqual([
      {
        provider: "openai",
        model: "gpt-4o",
        requests: 2,
        inputTokens: 60,
        outputTokens: 10,
        totalTokens: 70,
        estimatedCostMicroCents: 50,
      },
      {
        provider: "azure",
        model: "deploy",
        requests: 1,
        inputTokens: 40,
        outputTokens: 15,
        totalTokens: 55,
        estimatedCostMicroCents: 49,
      },
    ])
    expect(seen).toHaveLength(4)
  })
})

afterAll(() => mock.restore())
