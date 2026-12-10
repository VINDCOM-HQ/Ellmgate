import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import { SiemRecordV1, type SiemAuditSource } from "@vindcom/platform-core/schemas/siem-record"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const DIGEST = "d".repeat(64)

const state: {
  licensed: boolean
  module: ConsoleChangeHistory.Module | null
  asked: string[][]
} = { licensed: true, module: null, asked: [] }

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: {} }),
  hasLicenseFeature: () => state.licensed,
}))

mock.module("#lib/server/enterprise/loaders/console-change-history.ts", () => ({
  loadOptionalConsoleChangeHistory: async () => state.module,
}))

const { siemChangeValues } = await import("./siem-console-change")
const { buildSiemBatch } = await import("./siem-delivery")

function row(id: string, details: Record<string, unknown> | null): SiemAuditSource {
  return {
    id,
    actorId: "00000000-0000-0000-0000-000000000000",
    actorEmail: "admin@example.com",
    action: "update",
    resource: "memory-policy",
    resourceId: null,
    details,
    ipAddress: null,
    createdAt: new Date("2026-12-09T00:00:00.000Z"),
    chainSeq: 1,
    prevHash: null,
    rowHash: null,
    signature: null,
    signedAt: null,
  }
}

const CHANGED = "c1000000-0000-4000-8000-00000000000c"
const FORGED = "c1000000-0000-4000-8000-00000000000f"
const PLAIN = "c1000000-0000-4000-8000-0000000000aa"

const ROWS = [
  row(CHANGED, { change: { v: 1, fields: ["retentionDays"], masked: [], valuesDigest: DIGEST } }),
  row(FORGED, { change: { v: 1, fields: ["retentionDays"], masked: [], valuesDigest: "e".repeat(64) } }),
  row(PLAIN, { method: "GET" }),
]

function stored(auditId: string): ConsoleChangeHistory.StoredValues {
  return { auditId, before: { retentionDays: 30 }, after: { retentionDays: 90 }, complete: true, valuesDigest: DIGEST }
}

function fakeModule(valuesFor: ConsoleChangeHistory.Module["valuesFor"]): ConsoleChangeHistory.Module {
  return {
    digest: async () => DIGEST,
    record: async () => undefined,
    history: async () => ({ versions: [], headId: null }),
    version: async () => null,
    headId: async () => null,
    planRestore: async () => {
      throw new Error("not used")
    },
    valuesFor,
  }
}

const historyModule = fakeModule(async (_tenantId, ids) => {
  state.asked.push([...ids])
  return new Map(ids.map((id) => [id, stored(id)]))
})

function auditLines(payload: string) {
  return payload
    .trim()
    .split("\n")
    .map((line) => SiemRecordV1.parse(JSON.parse(line)))
    .flatMap((record) => (record.type === "audit" ? [record.audit] : []))
}

beforeEach(() => {
  state.licensed = true
  state.module = historyModule
  state.asked = []
})

describe("SIEM export of console change values", () => {
  it("joins the masked before and after values by audit id when the record matches its signed digest", async () => {
    const values = await siemChangeValues(TENANT, ROWS)
    expect(state.asked).toEqual([[CHANGED, FORGED]])
    expect([...values.keys()]).toEqual([CHANGED])
    const [changed, forged, plain] = auditLines(buildSiemBatch(ROWS, [], values).payload)
    expect(changed?.consoleChange).toEqual({
      before: { retentionDays: 30 },
      after: { retentionDays: 90 },
      complete: true,
      valuesDigest: DIGEST,
    })
    expect(forged?.consoleChange).toBeUndefined()
    expect(plain?.consoleChange).toBeUndefined()
  })

  it("exports field names only without the audit trail licence", async () => {
    state.licensed = false
    const values = await siemChangeValues(TENANT, ROWS)
    expect(values.size).toBe(0)
    expect(state.asked).toEqual([])
    const [changed] = auditLines(buildSiemBatch(ROWS, [], values).payload)
    expect(changed?.details).toEqual({ change: { v: 1, fields: ["retentionDays"], masked: [], valuesDigest: DIGEST } })
    expect(changed?.consoleChange).toBeUndefined()
  })

  it("exports field names only when the Enterprise module is absent or fails", async () => {
    state.module = null
    expect((await siemChangeValues(TENANT, ROWS)).size).toBe(0)
    state.module = fakeModule(async () => {
      throw new Error("down")
    })
    expect((await siemChangeValues(TENANT, ROWS)).size).toBe(0)
  })

  it("asks for nothing when the batch holds no console change", async () => {
    expect((await siemChangeValues(TENANT, [row(PLAIN, { method: "GET" })])).size).toBe(0)
    expect(state.asked).toEqual([])
  })
})
