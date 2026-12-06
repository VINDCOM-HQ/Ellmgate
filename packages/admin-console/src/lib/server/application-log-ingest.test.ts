import { describe, it, expect } from "bun:test"
import {
  ObservabilityIngestBatchSchema,
  OBSERVABILITY_LOG_LIMITS,
} from "@vindcom/platform-core/schemas/observability-log"
import { clampObservabilityTimestamp, normalizeAgentLogEntries } from "./application-log-ingest"

const FOREIGN_TENANT = "c0000000-0000-4000-8000-000000000099"

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    occurredAt: new Date().toISOString(),
    level: "info",
    message: "hello",
    service: "ellmgate-engine",
    ...overrides,
  }
}

describe("application-log-ingest", () => {
  it("clamps future timestamps to now", () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const clamped = clampObservabilityTimestamp(future)
    expect(Date.parse(clamped)).toBeLessThanOrEqual(Date.now() + 60_000)
  })

  it("forces tenant and user from the authenticated scope", () => {
    const tenantId = "a0000000-0000-4000-8000-000000000001"
    const userId = "b0000000-0000-4000-8000-000000000002"
    const parsed = ObservabilityIngestBatchSchema.parse({ entries: [entry()] })
    const [normalized] = normalizeAgentLogEntries(parsed.entries, { tenantId, userId })
    expect(normalized?.tenantId).toBe(tenantId)
    expect(normalized?.userId).toBe(userId)
  })

  it("refuses an entry that names its own tenant or user", () => {
    expect(ObservabilityIngestBatchSchema.safeParse({ entries: [entry({ tenantId: FOREIGN_TENANT })] }).success).toBe(
      false,
    )
    expect(ObservabilityIngestBatchSchema.safeParse({ entries: [entry({ userId: FOREIGN_TENANT })] }).success).toBe(
      false,
    )
  })

  it("stores gateway rows as system rows without a tenant", () => {
    const parsed = ObservabilityIngestBatchSchema.parse({ entries: [entry({ service: "gateway" })] })
    const [normalized] = normalizeAgentLogEntries(parsed.entries, { tenantId: undefined, userId: undefined })
    expect(normalized?.tenantId).toBeUndefined()
  })

  it("refuses unknown top-level entry fields instead of folding them into attributes", () => {
    expect(ObservabilityIngestBatchSchema.safeParse({ entries: [entry({ route: "/x" })] }).success).toBe(false)
  })

  it("keeps flat attributes through normalisation", () => {
    const parsed = ObservabilityIngestBatchSchema.parse({
      entries: [entry({ attributes: { route: "/x", status: 200 } })],
    })
    const [normalized] = normalizeAgentLogEntries(parsed.entries, { tenantId: undefined, userId: undefined })
    expect(normalized?.attributes).toEqual({ route: "/x", status: 200 })
  })

  it("rejects a batch over the entry limit and unknown top-level batch fields", () => {
    const entries = Array.from({ length: OBSERVABILITY_LOG_LIMITS.maxEntries + 1 }, () => entry())
    expect(ObservabilityIngestBatchSchema.safeParse({ entries }).success).toBe(false)
    expect(ObservabilityIngestBatchSchema.safeParse({ entries: [entry()], tenantId: FOREIGN_TENANT }).success).toBe(
      false,
    )
  })
})
