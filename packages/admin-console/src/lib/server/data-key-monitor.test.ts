import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

const MS_PER_DAY = 1000 * 60 * 60 * 24
const NOW = 1_800_000_000_000

let rows: Array<{ tenantId: string; createdAt: Date; rotatedAt: Date | null }> = []
const audited: Array<{ tenantId: string; ageDays: number; periodDays: number }> = []

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({ DEK_CRYPTO_PERIOD_DAYS: 365 }),
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: async () => rows }),
  }),
}))

mock.module("#schema", () => ({
  tenantDataKeyTable: { tenantId: "tenant_id", createdAt: "created_at", rotatedAt: "rotated_at" },
}))

mock.module("./audit", () => ({
  auditLogKeyRotationOverdue: async (params: { tenantId: string; ageDays: number; periodDays: number }) => {
    audited.push({ tenantId: params.tenantId, ageDays: params.ageDays, periodDays: params.periodDays })
  },
}))

const { auditOverdueDataKeys } = await import("./data-key-monitor")

describe("auditOverdueDataKeys", () => {
  beforeEach(() => {
    audited.length = 0
  })

  it("audits only keys past the crypto period, preferring rotatedAt over createdAt", () => {
    rows = [
      {
        tenantId: "t-overdue",
        createdAt: new Date(NOW - 500 * MS_PER_DAY),
        rotatedAt: new Date(NOW - 400 * MS_PER_DAY),
      },
      { tenantId: "t-fresh", createdAt: new Date(NOW - 10 * MS_PER_DAY), rotatedAt: null },
      {
        tenantId: "t-old-but-rotated",
        createdAt: new Date(NOW - 900 * MS_PER_DAY),
        rotatedAt: new Date(NOW - 5 * MS_PER_DAY),
      },
    ]
    return auditOverdueDataKeys(NOW).then((count) => {
      expect(count).toBe(1)
      expect(audited).toHaveLength(1)
      expect(audited[0]!.tenantId).toBe("t-overdue")
      expect(audited[0]!.ageDays).toBe(400)
      expect(audited[0]!.periodDays).toBe(365)
    })
  })

  it("audits a never-rotated key that is old by createdAt", async () => {
    rows = [{ tenantId: "t-old", createdAt: new Date(NOW - 366 * MS_PER_DAY), rotatedAt: null }]
    const count = await auditOverdueDataKeys(NOW)
    expect(count).toBe(1)
    expect(audited[0]!.tenantId).toBe("t-old")
  })

  it("audits nothing when all keys are within period", async () => {
    rows = [{ tenantId: "t-a", createdAt: new Date(NOW - 30 * MS_PER_DAY), rotatedAt: null }]
    const count = await auditOverdueDataKeys(NOW)
    expect(count).toBe(0)
    expect(audited).toHaveLength(0)
  })
})

afterAll(() => {
  mock.restore()
})
