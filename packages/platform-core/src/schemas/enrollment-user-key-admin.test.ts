import { describe, expect, test } from "bun:test"
import { EnrollmentUserKeyAdmin } from "./enrollment-user-key-admin"

const ID = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const WOULD_REFUSE = {
  windowDays: 7,
  users: 3,
  reasons: { noProof: 1, asserted: 1, attestationStale: 0, noMak: 1, machineProof: 0 },
}

describe("EnrollmentUserKeyAdmin request bodies", () => {
  test("revoking one key blocks by default and refuses unknown fields", () => {
    expect(EnrollmentUserKeyAdmin.RevokeKey.parse({})).toEqual({ block: true })
    expect(EnrollmentUserKeyAdmin.RevokeKey.parse({ block: false })).toEqual({ block: false })
    expect(EnrollmentUserKeyAdmin.RevokeKey.safeParse({ block: "yes" }).success).toBe(false)
    expect(EnrollmentUserKeyAdmin.RevokeKey.safeParse({ block: true, userId: ID }).success).toBe(false)
  })

  test("revoking a user's keys names exactly one user by id", () => {
    expect(EnrollmentUserKeyAdmin.RevokeForUser.safeParse({ scope: "user", userId: ID }).success).toBe(true)
    expect(EnrollmentUserKeyAdmin.RevokeForUser.safeParse({ scope: "all" }).success).toBe(false)
    expect(EnrollmentUserKeyAdmin.RevokeForUser.safeParse({ scope: "user", userId: "../x" }).success).toBe(false)
  })

  test("the per-machine cap is 1 to 1,000 or null", () => {
    expect(EnrollmentUserKeyAdmin.CapOverride.safeParse({ cap: 1 }).success).toBe(true)
    expect(EnrollmentUserKeyAdmin.CapOverride.safeParse({ cap: 1000 }).success).toBe(true)
    expect(EnrollmentUserKeyAdmin.CapOverride.safeParse({ cap: null }).success).toBe(true)
    expect(EnrollmentUserKeyAdmin.CapOverride.safeParse({ cap: 0 }).success).toBe(false)
    expect(EnrollmentUserKeyAdmin.CapOverride.safeParse({ cap: 1001 }).success).toBe(false)
    expect(EnrollmentUserKeyAdmin.CapOverride.safeParse({ cap: 2.5 }).success).toBe(false)
    expect(EnrollmentUserKeyAdmin.CapOverride.safeParse({}).success).toBe(false)
  })

  test("settings updates are bounded and take an optional step-up password", () => {
    const parse = (value: unknown) => EnrollmentUserKeyAdmin.SettingsUpdate.safeParse(value).success
    expect(parse({ userKeyCapDefault: 25, userKeyDormantDays: 90, attestationMaxAgeHours: 24 })).toBe(true)
    expect(parse({ requireEnrolledDeviceMode: "off", password: "p" })).toBe(true)
    expect(parse({ userKeyDormantDays: 6 })).toBe(false)
    expect(parse({ userKeyDormantDays: 366 })).toBe(false)
    expect(parse({ attestationMaxAgeHours: 0 })).toBe(false)
    expect(parse({ attestationMaxAgeHours: 169 })).toBe(false)
    expect(parse({ userKeyCapDefault: 1001 })).toBe(false)
    expect(parse({})).toBe(false)
    expect(parse({ password: "" })).toBe(false)
    expect(parse({ unknown: true })).toBe(false)
  })

  test("Require enrolled device takes one of three modes and refuses a boolean", () => {
    const parse = (value: unknown) => EnrollmentUserKeyAdmin.SettingsUpdate.safeParse(value).success
    for (const mode of ["off", "report", "enforce"]) expect(parse({ requireEnrolledDeviceMode: mode })).toBe(true)
    expect(parse({ requireEnrolledDeviceMode: "report", password: "p" })).toBe(true)
    expect(parse({ requireEnrolledDeviceMode: "audit" })).toBe(false)
    expect(parse({ requireEnrolledDeviceMode: "ENFORCE" })).toBe(false)
    expect(parse({ requireEnrolledDeviceMode: null })).toBe(false)
    expect(parse({ requireEnrolledDevice: true })).toBe(false)
    expect(parse({ requireEnrolledDeviceMode: "enforce", requireEnrolledDevice: true })).toBe(false)
  })

  test("only enforce enforces", () => {
    expect(EnrollmentUserKeyAdmin.ENROLLED_DEVICE_MODES).toEqual(["off", "report", "enforce"])
    expect(EnrollmentUserKeyAdmin.enforces("enforce")).toBe(true)
    expect(EnrollmentUserKeyAdmin.enforces("report")).toBe(false)
    expect(EnrollmentUserKeyAdmin.enforces("off")).toBe(false)
  })
})

describe("EnrollmentUserKeyAdmin views", () => {
  test("a user key view never carries key material beyond the thumbprint", () => {
    const view = {
      id: ID,
      activationId: ID,
      userId: ID,
      userEmail: "sam@example.test",
      userDisplayName: "Sam",
      binding: "asserted",
      status: "active",
      statusReason: null,
      keyThumbprint: "A".repeat(43),
      attestedAt: null,
      lastSeenAt: null,
      createdAt: "2026-10-18T00:00:00.000Z",
      closedAt: null,
      platform: "linux",
      agentVersion: null,
    }
    expect(EnrollmentUserKeyAdmin.UserKeyView.safeParse(view).success).toBe(true)
    expect(EnrollmentUserKeyAdmin.UserKeyView.safeParse({ ...view, keyPub: "x" }).success).toBe(false)
  })

  test("readiness reports one count per tier, the refused users and the device sessions", () => {
    const counts = { attestedFresh: 1, attestedStale: 0, asserted: 2, userEnrollment: 3, proofLess: 4 }
    const deviceSessions = { attestedFresh: 2, attestedStale: 1, asserted: 3, userEnrollment: 3, proofLess: 5 }
    const gateway = {
      state: "confirmed",
      lastPollAt: "2027-01-15T08:00:00.000Z",
      pollers: [{ replica: "r", lastPollAt: "2027-01-15T08:00:00.000Z", deviceEnforcement: true, reportMode: true }],
    }
    const readiness = { windowDays: 7, counts, refusedUsers: 7, deviceSessions, wouldRefuse: WOULD_REFUSE, gateway }
    expect(EnrollmentUserKeyAdmin.Readiness.safeParse(readiness).success).toBe(true)
    expect(
      EnrollmentUserKeyAdmin.Readiness.safeParse({ ...readiness, counts: { ...counts, asserted: -1 } }).success,
    ).toBe(false)
    expect(EnrollmentUserKeyAdmin.Readiness.safeParse({ ...readiness, refusedUsers: -1 }).success).toBe(false)
    expect(EnrollmentUserKeyAdmin.Readiness.safeParse({ ...readiness, refusedUsers: undefined }).success).toBe(false)
    expect(
      EnrollmentUserKeyAdmin.Readiness.safeParse({ ...readiness, deviceSessions: { ...deviceSessions, other: 1 } })
        .success,
    ).toBe(false)
  })

  test("the refused tiers are the ones Require enrolled device refuses", () => {
    expect([...EnrollmentUserKeyAdmin.REFUSED_TIERS].sort()).toEqual(["asserted", "attestedStale", "proofLess"])
    expect([...EnrollmentUserKeyAdmin.TIERS].sort()).toEqual([
      "asserted",
      "attestedFresh",
      "attestedStale",
      "proofLess",
      "userEnrollment",
    ])
  })

  test("readiness reports whether a gateway confirmed device enforcement", () => {
    const counts = { attestedFresh: 0, attestedStale: 0, asserted: 0, userEnrollment: 0, proofLess: 0 }
    const parse = (gateway: unknown) =>
      EnrollmentUserKeyAdmin.Readiness.safeParse({
        windowDays: 7,
        counts,
        refusedUsers: 0,
        deviceSessions: counts,
        wouldRefuse: WOULD_REFUSE,
        gateway,
      })
    expect(parse({ state: "never", lastPollAt: null, pollers: null }).success).toBe(true)
    const poller = { replica: "legacy:abc", lastPollAt: "2026-10-18T00:00:00.000Z", deviceEnforcement: true }
    expect(parse({ state: "confirmed", lastPollAt: null, pollers: [{ ...poller, reportMode: false }] }).success).toBe(
      true,
    )
    expect(parse({ state: "confirmed", lastPollAt: null, pollers: [poller] }).success).toBe(false)
    expect(parse({ state: "never", lastPollAt: null }).success).toBe(false)
    expect(parse({ state: "online", lastPollAt: null, pollers: [] }).success).toBe(false)
    expect(parse({ state: "stale", lastPollAt: "yesterday", pollers: [] }).success).toBe(false)
    expect(parse(undefined).success).toBe(false)
  })

  test("readiness reports the users report mode would have refused, by reason", () => {
    const counts = { attestedFresh: 0, attestedStale: 0, asserted: 0, userEnrollment: 0, proofLess: 0 }
    const parse = (wouldRefuse: unknown) =>
      EnrollmentUserKeyAdmin.Readiness.safeParse({
        windowDays: 7,
        counts,
        refusedUsers: 0,
        deviceSessions: counts,
        wouldRefuse,
        gateway: { state: "never", lastPollAt: null, pollers: null },
      }).success
    expect(parse(WOULD_REFUSE)).toBe(true)
    expect(parse({ ...WOULD_REFUSE, users: -1 })).toBe(false)
    expect(parse({ ...WOULD_REFUSE, reasons: { ...WOULD_REFUSE.reasons, revoked: 1 } })).toBe(false)
    expect(parse(undefined)).toBe(false)
  })

  test("settings list the exempt first-party browser clients", () => {
    const settings = {
      requireEnrolledDeviceMode: "off",
      exemptBrowserClients: [
        { issuer: "local", clientId: "ellmgate-webui" },
        { issuer: "enterprise", clientId: "webui-spa" },
      ],
      enterpriseWebui: "missing",
      userKeyCapDefault: 25,
      userKeyDormantDays: 90,
      attestationMaxAgeHours: 24,
    }
    expect(EnrollmentUserKeyAdmin.Settings.safeParse(settings).success).toBe(true)
    expect(EnrollmentUserKeyAdmin.Settings.safeParse({ ...settings, enterpriseWebui: "maybe" }).success).toBe(false)
    expect(
      EnrollmentUserKeyAdmin.Settings.safeParse({ ...settings, requireEnrolledDeviceAvailable: true }).success,
    ).toBe(false)
    expect(
      EnrollmentUserKeyAdmin.Settings.safeParse({ ...settings, requireEnrolledDeviceMode: "report" }).success,
    ).toBe(true)
    expect(
      EnrollmentUserKeyAdmin.Settings.safeParse({ ...settings, requireEnrolledDeviceMode: "enforce" }).success,
    ).toBe(true)
    expect(EnrollmentUserKeyAdmin.Settings.safeParse({ ...settings, requireEnrolledDevice: true }).success).toBe(false)
    const { requireEnrolledDeviceMode: _mode, ...withoutMode } = settings
    expect(EnrollmentUserKeyAdmin.Settings.safeParse(withoutMode).success).toBe(false)
  })
})
