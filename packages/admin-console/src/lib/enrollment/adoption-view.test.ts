import { describe, expect, it } from "bun:test"
import type { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import {
  STATE_ORDER,
  attestedShare,
  bindingLabel,
  deviceSessionsLabel,
  formatPercent,
  keyPlatformLabel,
  stateRows,
  tierLabel,
} from "./adoption-view"

const share = (count: number, percent: number, ratio = percent / 100) => ({ count, share: ratio, percent })

const REPORT: EnrollmentAdoption.Report = {
  generatedAt: "2027-01-15T08:00:00.000Z",
  windowDays: 7,
  attestationMaxAgeHours: 24,
  devices: {
    total: 10,
    states: {
      attestedTpm: share(4, 40),
      attestedSoftware: share(1, 10),
      attestable: share(3, 30),
      nonWindows: share(1, 10),
      userEnrolled: share(1, 10),
    },
  },
  userKeys: { total: 0, admitted: share(0, 0), byBindingPlatform: [] },
  proofLess: { total: 0, byAgentVersion: [], otherVersions: share(0, 0) },
}

describe("stateRows", () => {
  it("lists every adoption state once, in a fixed order, with a label and next step", () => {
    const rows = stateRows(REPORT)
    expect(rows.map((row) => row.state)).toEqual([...STATE_ORDER])
    expect([...STATE_ORDER].sort()).toEqual([...EnrollmentToken.ATTESTATION_STATES].sort())
    expect(rows.find((row) => row.state === "attestable")?.hint).toContain(
      '"C:\\Program Files\\Ellmgate\\ellmgate-engine.exe" enrollment attest --machine',
    )
    expect(rows.map((row) => row.hint).join(" ")).not.toMatch(/(?<![\w\\/-])ellmgate (?:enroll|enrollment|unenroll)\b/)
    expect(rows.every((row) => row.label.length > 0 && !row.label.includes("_"))).toBe(true)
  })

  it("marks only the states that need an administrator's action", () => {
    const actionable = stateRows(REPORT)
      .filter((row) => row.badge.className === "badge badge-amber")
      .map((row) => row.state)
    expect(actionable).toEqual(["attestable"])
  })
})

describe("formatting", () => {
  it("formats percentages with one decimal and drops a trailing zero", () => {
    expect(formatPercent(share(1, 33.3))).toBe("33.3%")
    expect(formatPercent(share(1, 50))).toBe("50%")
    expect(formatPercent(share(0, 0))).toBe("0%")
  })

  it("reports the attested share of the fleet", () => {
    expect(attestedShare(REPORT)).toBe("50%")
    expect(attestedShare({ ...REPORT, devices: { ...REPORT.devices, total: 0 } })).toBe("0%")
  })

  it("labels tiers, bindings and reported platforms in plain words", () => {
    expect(tierLabel("refused")).toBe("Would be refused")
    expect(tierLabel("proofLess")).toBe("No device proof")
    expect(bindingLabel("machine_attested")).toBe("Machine-attested")
    expect(bindingLabel("asserted")).toBe("Asserted")
    expect(keyPlatformLabel("macos")).toBe("macOS")
    expect(keyPlatformLabel("unknown")).toBe("Not reported")
  })
})

describe("deviceSessionsLabel", () => {
  it("lists only the tiers a user has devices in, admitted tiers first", () => {
    expect(
      deviceSessionsLabel({ attestedFresh: 1, attestedStale: 0, asserted: 2, userEnrollment: 0, proofLess: 1 }),
    ).toBe("Attested: 1, Asserted: 2, No device proof: 1")
  })
})
