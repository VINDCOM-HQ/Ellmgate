import { describe, expect, test } from "bun:test"
import { EnrollmentAdoption } from "./enrollment-adoption"
import { EnrollmentToken } from "./enrollment-token"

const ID = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const share = (count: number, total: number) => ({
  count,
  share: total === 0 ? 0 : count / total,
  percent: total === 0 ? 0 : (count * 100) / total,
})
const TIERS = { attestedFresh: 1, attestedStale: 0, asserted: 1, userEnrollment: 0, proofLess: 0 }

function report() {
  return {
    generatedAt: "2027-01-15T08:00:00.000Z",
    windowDays: 7,
    attestationMaxAgeHours: 24,
    devices: {
      total: 5,
      states: {
        attestedTpm: share(1, 5),
        attestedSoftware: share(1, 5),
        attestable: share(1, 5),
        nonWindows: share(1, 5),
        userEnrolled: share(1, 5),
      },
    },
    userKeys: {
      total: 3,
      admitted: share(1, 3),
      byBindingPlatform: [
        { binding: "machine_attested", platform: "windows", admitted: 1, ...share(2, 3) },
        { binding: "asserted", platform: "unknown", admitted: 0, ...share(1, 3) },
      ],
    },
    proofLess: {
      total: 4,
      byAgentVersion: [{ agentVersion: "1.2.3", ...share(3, 4) }],
      otherVersions: share(1, 4),
    },
  }
}

describe("EnrollmentAdoption.Report", () => {
  test("accepts a report with every device state, user keys and proof-less registrations", () => {
    expect(EnrollmentAdoption.Report.safeParse(report()).success).toBe(true)
  })

  test("has one device share per adoption state", () => {
    expect(Object.keys(EnrollmentAdoption.DeviceStates.shape)).toEqual(
      EnrollmentToken.ATTESTATION_STATES.map((state) => EnrollmentAdoption.DEVICE_STATE_KEYS[state]),
    )
  })

  test("needs every device state exactly once and refuses unknown members", () => {
    const value = report()
    const { userEnrolled: _dropped, ...missing } = value.devices.states
    expect(
      EnrollmentAdoption.Report.safeParse({ ...value, devices: { ...value.devices, states: missing } }).success,
    ).toBe(false)
    expect(
      EnrollmentAdoption.Report.safeParse({
        ...value,
        devices: { ...value.devices, states: { ...value.devices.states, cloned: share(0, 6) } },
      }).success,
    ).toBe(false)
    expect(EnrollmentAdoption.Report.safeParse({ ...value, tenantId: ID }).success).toBe(false)
  })

  test("bounds shares, percentages and the agent version text", () => {
    const value = report()
    const bad = [
      { ...value, userKeys: { ...value.userKeys, admitted: { count: 1, share: 1.5, percent: 150 } } },
      { ...value, userKeys: { ...value.userKeys, admitted: { count: -1, share: 0, percent: 0 } } },
      {
        ...value,
        proofLess: { ...value.proofLess, byAgentVersion: [{ agentVersion: "x".repeat(65), ...share(1, 4) }] },
      },
    ]
    for (const candidate of bad) expect(EnrollmentAdoption.Report.safeParse(candidate).success).toBe(false)
  })
})

describe("EnrollmentAdoption drill-down queries", () => {
  test("device pages name one state, an optional cursor and at most 500 rows", () => {
    expect(EnrollmentAdoption.DeviceQuery.parse({ state: "attestable" })).toEqual({ state: "attestable", limit: 100 })
    expect(EnrollmentAdoption.DeviceQuery.parse({ state: "non_windows", cursor: "abc_-1", limit: "500" })).toEqual({
      state: "non_windows",
      cursor: "abc_-1",
      limit: 500,
    })
    for (const query of [
      {},
      { state: "attested" },
      { state: "attestable", limit: "0" },
      { state: "attestable", limit: "501" },
      { state: "attestable", cursor: "../x" },
      { state: "attestable", tenantId: ID },
    ]) {
      expect(EnrollmentAdoption.DeviceQuery.safeParse(query).success).toBe(false)
    }
  })

  test("user pages name one tier or the refused users", () => {
    for (const tier of ["attestedFresh", "attestedStale", "asserted", "userEnrollment", "proofLess", "refused"]) {
      expect(EnrollmentAdoption.UserQuery.safeParse({ tier }).success).toBe(true)
    }
    expect(EnrollmentAdoption.UserQuery.safeParse({ tier: "admitted" }).success).toBe(false)
    expect(EnrollmentAdoption.UserQuery.safeParse({ tier: "refused", limit: "1000" }).success).toBe(false)
  })

  test("user rows carry the user's device sessions per tier and nothing else", () => {
    const row = { userId: ID, email: "a@example.test", displayName: null, deviceSessions: TIERS }
    expect(EnrollmentAdoption.UserPage.safeParse({ data: [row], nextCursor: null }).success).toBe(true)
    expect(EnrollmentAdoption.UserPage.safeParse({ data: [{ ...row, tenantId: ID }], nextCursor: null }).success).toBe(
      false,
    )
    expect(EnrollmentAdoption.UserPage.safeParse({ data: [], nextCursor: "a/b" }).success).toBe(false)
  })
})
