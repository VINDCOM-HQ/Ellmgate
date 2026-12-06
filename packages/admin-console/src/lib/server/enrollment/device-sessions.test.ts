import { describe, expect, it } from "bun:test"
import {
  deviceSessions,
  summariseSessions,
  usersInTier,
  type KeySessionRow,
  type RegistrationSessionRow,
} from "./device-sessions"

const NOW = new Date("2027-01-15T08:00:00.000Z")
const HOUR = 3_600_000
const U1 = "10000000-0000-4000-8000-000000000001"
const U2 = "10000000-0000-4000-8000-000000000002"
const U3 = "10000000-0000-4000-8000-000000000003"
const A1 = "a0000000-0000-4000-8000-000000000001"
const A2 = "a0000000-0000-4000-8000-000000000002"
const A3 = "a0000000-0000-4000-8000-000000000003"
const R1 = "f0000000-0000-4000-8000-000000000001"
const R2 = "f0000000-0000-4000-8000-000000000002"

function key(overrides: Partial<KeySessionRow>): KeySessionRow {
  return {
    userId: U1,
    activationId: A1,
    binding: "machine_attested",
    attestedAt: new Date(NOW.getTime() - HOUR),
    makThumbprint: "m".repeat(43),
    ...overrides,
  }
}

function registration(overrides: Partial<RegistrationSessionRow>): RegistrationSessionRow {
  return {
    id: R1,
    userId: U1,
    activationId: null,
    activationStatus: null,
    userKeyId: null,
    scope: null,
    ...overrides,
  }
}

function sessionsOf(keys: KeySessionRow[], registrations: RegistrationSessionRow[]) {
  return deviceSessions({ keys, registrations, now: NOW, attestationMaxAgeHours: 24 })
}

describe("deviceSessions", () => {
  it("gives each (user, activation) one session and each unbound registration its own", () => {
    const sessions = sessionsOf(
      [key({}), key({ activationId: A2, binding: "asserted", attestedAt: null })],
      [registration({ id: R1 }), registration({ id: R2, activationId: A1, activationStatus: "active", userKeyId: R1 })],
    )
    expect(sessions.map((session) => session.tier).sort()).toEqual(["asserted", "attestedFresh", "proofLess"])
  })

  it("classifies attestation freshness, missing MAKs and asserted keys", () => {
    const tiers = sessionsOf(
      [
        key({}),
        key({ userId: U2, attestedAt: new Date(NOW.getTime() - 24 * HOUR) }),
        key({ userId: U3, makThumbprint: null }),
      ],
      [],
    ).map((session) => [session.userId, session.tier])
    expect(tiers).toEqual([
      [U1, "attestedFresh"],
      [U2, "attestedStale"],
      [U3, "asserted"],
    ])
  })

  it("keeps the weaker tier when one user holds two keys on the same machine", () => {
    const sessions = sessionsOf([key({}), key({ binding: "asserted", attestedAt: null })], [])
    expect(sessions).toEqual([{ userId: U1, device: `a:${A1}`, tier: "asserted" }])
  })

  it("counts a registration bound to a user-scope activation without a key as a user enrolment", () => {
    const sessions = sessionsOf(
      [],
      [
        registration({ activationId: A1, activationStatus: "active", scope: "user" }),
        registration({ id: R2, userId: U2, activationId: A2, activationStatus: "active", scope: "machine" }),
        registration({ userId: U3, activationId: A3, activationStatus: "active", scope: null }),
      ],
    )
    expect(sessions.map((session) => session.tier)).toEqual(["userEnrollment", "asserted", "asserted"])
  })

  it("treats a registration bound to an activation that is no longer active as proof-less", () => {
    const sessions = sessionsOf([], [registration({ activationId: A1, activationStatus: "unenrolled", scope: "user" })])
    expect(sessions.map((session) => session.tier)).toEqual(["proofLess"])
  })

  it("never lets a key-bound registration override the key's own tier", () => {
    const sessions = sessionsOf(
      [key({ attestedAt: new Date(NOW.getTime() - 30 * HOUR) })],
      [registration({ activationId: A1, activationStatus: "active", userKeyId: R2, scope: "machine" })],
    )
    expect(sessions).toEqual([{ userId: U1, device: `a:${A1}`, tier: "attestedStale" }])
  })

  it("ignores keys whose user was deleted", () => {
    expect(sessionsOf([key({ userId: null })], [])).toEqual([])
  })
})

describe("summariseSessions", () => {
  it("counts a user with one attested and one asserted device as refused, keeping the best tier per user", () => {
    const sessions = sessionsOf(
      [
        key({}),
        key({ activationId: A2, binding: "asserted", attestedAt: null }),
        key({ userId: U2, activationId: A3 }),
      ],
      [registration({ userId: U3 })],
    )
    expect(summariseSessions(sessions)).toEqual({
      counts: { attestedFresh: 2, attestedStale: 0, asserted: 0, userEnrollment: 0, proofLess: 1 },
      refusedUsers: 2,
      deviceSessions: { attestedFresh: 2, attestedStale: 0, asserted: 1, userEnrollment: 0, proofLess: 1 },
    })
  })

  it("never counts a user refused when every device is admitted", () => {
    const sessions = sessionsOf(
      [key({})],
      [registration({ id: R2, activationId: A2, activationStatus: "active", scope: "user" })],
    )
    expect(summariseSessions(sessions).refusedUsers).toBe(0)
  })

  it("is empty for no sessions", () => {
    expect(summariseSessions([])).toEqual({
      counts: { attestedFresh: 0, attestedStale: 0, asserted: 0, userEnrollment: 0, proofLess: 0 },
      refusedUsers: 0,
      deviceSessions: { attestedFresh: 0, attestedStale: 0, asserted: 0, userEnrollment: 0, proofLess: 0 },
    })
  })
})

describe("usersInTier", () => {
  const sessions = sessionsOf(
    [key({ userId: U2 }), key({ userId: U2, activationId: A2, binding: "asserted", attestedAt: null })],
    [
      registration({ userId: U1 }),
      registration({ id: R2, userId: U3, activationId: A3, activationStatus: "active", scope: "user" }),
    ],
  )

  it("lists users with at least one device session in the tier, ordered by user id", () => {
    expect(usersInTier(sessions, "attestedFresh").map((row) => row.userId)).toEqual([U2])
    expect(usersInTier(sessions, "userEnrollment").map((row) => row.userId)).toEqual([U3])
  })

  it("lists every user that would be refused with their sessions per tier", () => {
    expect(usersInTier(sessions, "refused")).toEqual([
      {
        userId: U1,
        deviceSessions: { attestedFresh: 0, attestedStale: 0, asserted: 0, userEnrollment: 0, proofLess: 1 },
      },
      {
        userId: U2,
        deviceSessions: { attestedFresh: 1, attestedStale: 0, asserted: 1, userEnrollment: 0, proofLess: 0 },
      },
    ])
  })
})
