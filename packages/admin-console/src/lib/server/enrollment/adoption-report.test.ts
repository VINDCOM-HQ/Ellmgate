import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { ApiError } from "#lib/server/api-utils.ts"
import type { DeviceSession } from "./device-sessions"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const user = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`

let sessions: DeviceSession[] = []
const sessionCalls: Array<{ tenantId: string; windowDays: number }> = []
const userCalls: Array<{ tenantId: string; ids: readonly string[] }> = []
const pageCalls: Array<{ tenantId: string; query: Record<string, unknown> }> = []

mock.module("#db", () => ({ db: () => ({}), withTenantDbTransaction: async () => [] }))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))
mock.module("./user-key-admin", () => ({
  loadDeviceSessions: async (tenantId: string, _now: Date, windowDays: number) => {
    sessionCalls.push({ tenantId, windowDays })
    return { sessions, attestationMaxAgeHours: 24 }
  },
  usersById: async (tenantId: string, ids: readonly string[]) => {
    userCalls.push({ tenantId, ids })
    return new Map(ids.map((id) => [id, { email: `${id.slice(-2)}@example.test`, displayName: null }]))
  },
}))
mock.module("./activation-read", () => ({
  listActivationPage: async (tenantId: string, query: Record<string, unknown>) => {
    pageCalls.push({ tenantId, query })
    return { items: [], nextCursor: null }
  },
}))

const report = await import("./adoption-report")
const { encodeUserCursor } = await import("./page-cursor")

beforeEach(() => {
  sessions = []
  sessionCalls.length = 0
  userCalls.length = 0
  pageCalls.length = 0
})

afterAll(() => mock.restore())

describe("shareOf", () => {
  it("rounds shares and percentages and never divides by zero", () => {
    expect(report.shareOf(1, 3)).toEqual({ count: 1, share: 0.3333, percent: 33.3 })
    expect(report.shareOf(2, 2)).toEqual({ count: 2, share: 1, percent: 100 })
    expect(report.shareOf(0, 0)).toEqual({ count: 0, share: 0, percent: 0 })
  })
})

describe("deviceStatesReport", () => {
  it("puts every device in exactly one state and reports a share for every state", () => {
    const result = report.deviceStatesReport([
      { state: "attested_tpm", count: 2 },
      { state: "attestable", count: 2 },
    ])
    expect(result.total).toBe(4)
    expect(Object.keys(result.states).sort()).toEqual(
      ["attestable", "attestedSoftware", "attestedTpm", "nonWindows", "userEnrolled"].sort(),
    )
    expect(result.states.attestedTpm).toEqual({ count: 2, share: 0.5, percent: 50 })
    expect(result.states.nonWindows).toEqual({ count: 0, share: 0, percent: 0 })
    const sum = Object.values(result.states).reduce((total, state) => total + state.count, 0)
    expect(sum).toBe(result.total)
  })

  it("ignores a state the classifier never produces", () => {
    expect(report.deviceStatesReport([{ state: "cloned", count: 5 }]).total).toBe(0)
  })
})

describe("userKeysReport", () => {
  it("groups user keys by binding and reported platform with the admitted share", () => {
    const result = report.userKeysReport([
      { binding: "machine_attested", platform: "windows", count: 3, admitted: 2 },
      { binding: "asserted", platform: "macos", count: 1, admitted: 0 },
      { binding: "asserted", platform: null, count: 1, admitted: 0 },
      { binding: "asserted", platform: "solaris", count: 1, admitted: 0 },
    ])
    expect(result.total).toBe(6)
    expect(result.admitted).toEqual({ count: 2, share: 0.3333, percent: 33.3 })
    expect(result.byBindingPlatform).toEqual([
      { binding: "machine_attested", platform: "windows", admitted: 2, count: 3, share: 0.5, percent: 50 },
      { binding: "asserted", platform: "macos", admitted: 0, count: 1, share: 0.1667, percent: 16.7 },
      { binding: "asserted", platform: "unknown", admitted: 0, count: 2, share: 0.3333, percent: 33.3 },
    ])
  })
})

describe("proofLessReport", () => {
  it("lists the most common agent versions and rolls the rest into other versions", () => {
    const rows = Array.from({ length: EnrollmentAdoption.MAX_AGENT_VERSIONS + 2 }, (_, index) => ({
      agentVersion: `1.0.${index}`,
      count: index + 1,
    }))
    const result = report.proofLessReport(rows)
    const total = rows.reduce((sum, row) => sum + row.count, 0)
    expect(result.total).toBe(total)
    expect(result.byAgentVersion).toHaveLength(EnrollmentAdoption.MAX_AGENT_VERSIONS)
    expect(result.byAgentVersion[0]?.agentVersion).toBe(`1.0.${EnrollmentAdoption.MAX_AGENT_VERSIONS + 1}`)
    expect(result.otherVersions.count).toBe(1 + 2)
    const listed = result.byAgentVersion.reduce((sum, row) => sum + row.count, 0)
    expect(listed + result.otherVersions.count).toBe(total)
  })

  it("is empty without proof-less registrations", () => {
    expect(report.proofLessReport([])).toEqual({
      total: 0,
      byAgentVersion: [],
      otherVersions: { count: 0, share: 0, percent: 0 },
    })
  })
})

describe("adoptionDevicePage", () => {
  it("lists active activations of the caller's tenant in one state", async () => {
    await report.adoptionDevicePage(TENANT, { state: "attestable", limit: 50 })
    expect(pageCalls).toEqual([{ tenantId: TENANT, query: { status: "active", attestation: "attestable", limit: 50 } }])
  })
})

describe("adoptionUserPage", () => {
  const fresh = (n: number): DeviceSession => ({ userId: user(n), device: `a:${n}`, tier: "attestedFresh" })
  const asserted = (n: number): DeviceSession => ({ userId: user(n), device: `a:x${n}`, tier: "asserted" })

  it("pages users in a tier by user id until every user has been listed", async () => {
    sessions = Array.from({ length: 1201 }, (_, index) => fresh(index + 1))
    const seen: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < 5; page += 1) {
      const result = await report.adoptionUserPage(TENANT, { tier: "attestedFresh", limit: 500, cursor }, new Date())
      seen.push(...result.data.map((item) => item.userId))
      if (!result.nextCursor) break
      cursor = result.nextCursor
    }
    expect(seen).toHaveLength(1201)
    expect(new Set(seen).size).toBe(1201)
    expect(sessionCalls.every((call) => call.tenantId === TENANT && call.windowDays === 7)).toBe(true)
    expect(userCalls.every((call) => call.tenantId === TENANT && call.ids.length <= 500)).toBe(true)
  })

  it("lists a user with one attested and one asserted device among the refused", async () => {
    sessions = [fresh(1), asserted(1), fresh(2)]
    const result = await report.adoptionUserPage(TENANT, { tier: "refused", limit: 100 }, new Date())
    expect(result.data).toEqual([
      {
        userId: user(1),
        email: "01@example.test",
        displayName: null,
        deviceSessions: { attestedFresh: 1, attestedStale: 0, asserted: 1, userEnrollment: 0, proofLess: 0 },
      },
    ])
    expect(result.nextCursor).toBeNull()
  })

  it("refuses a tampered cursor or one issued for another tier with 400", async () => {
    sessions = [fresh(1)]
    for (const cursor of ["bm90LWpzb24", encodeUserCursor("asserted", user(1))]) {
      const failure = await report
        .adoptionUserPage(TENANT, { tier: "refused", limit: 100, cursor }, new Date())
        .catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(ApiError)
      expect((failure as ApiError).status).toBe(400)
    }
  })
})
