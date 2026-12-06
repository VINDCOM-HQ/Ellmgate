import { beforeEach, describe, expect, it, mock } from "bun:test"

const audits: Array<{ tenantId: string; action: string; details: Record<string, unknown> }> = []

mock.module("./audit", () => ({
  auditSystemEvent: async (event: { tenantId: string; action: string; details: Record<string, unknown> }) => {
    audits.push(event)
  },
}))

const { purgeExpiredSessionExports, SESSION_EXPORT_PURGE_BATCH_SIZE } = await import("./purge")

function rows(tenantId: string, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${tenantId}-${index}`,
    tenant_id: tenantId,
    origin: "engine",
  }))
}

beforeEach(() => {
  audits.length = 0
})

describe("purgeExpiredSessionExports", () => {
  it("drains full batches and audits one count per tenant", async () => {
    const batches = [[...rows("a", SESSION_EXPORT_PURGE_BATCH_SIZE - 1), ...rows("b", 1)], rows("a", 2)]
    let calls = 0
    const total = await purgeExpiredSessionExports(async () => batches[calls++] ?? [])
    expect(total).toBe(SESSION_EXPORT_PURGE_BATCH_SIZE + 2)
    expect(calls).toBe(2)
    expect(audits).toEqual([
      {
        tenantId: "a",
        action: "purge",
        details: { count: SESSION_EXPORT_PURGE_BATCH_SIZE + 1, reason: "expired_or_revoked" },
      },
      { tenantId: "b", action: "purge", details: { count: 1, reason: "expired_or_revoked" } },
    ])
  })

  it("writes no audit row when nothing is due", async () => {
    expect(await purgeExpiredSessionExports(async () => [])).toBe(0)
    expect(audits).toEqual([])
  })
})
