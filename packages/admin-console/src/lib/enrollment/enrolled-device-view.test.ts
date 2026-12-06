import { describe, expect, it } from "bun:test"
import {
  BROWSER_SCOPE_NOTE,
  canSelectMode,
  gatewayBadge,
  MODE_OPTIONS,
  modeBadge,
  needsOwnerStepUp,
  readinessSummary,
  settingsErrorMessage,
  webuiWarning,
  wouldRefuseSummary,
} from "./enrolled-device-view"

const COUNTS = { attestedFresh: 4, attestedStale: 1, asserted: 2, userEnrollment: 3, proofLess: 5 }
const P3 = {
  replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
  lastPollAt: "2027-01-15T08:00:00.000Z",
  deviceEnforcement: true,
  reportMode: false,
}
const P44 = { ...P3, replica: "1b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d", reportMode: true }
const LEGACY = {
  replica: "legacy:abc",
  lastPollAt: "2027-01-15T08:00:00.000Z",
  deviceEnforcement: false,
  reportMode: false,
}

describe("gatewayBadge", () => {
  it("shows a gateway that confirmed enforcement in the last five minutes as enforcing", () => {
    expect(gatewayBadge({ state: "confirmed", lastPollAt: "2027-01-15T08:00:00.000Z", pollers: [P3] })).toEqual({
      label: "Gateway ready",
      className: "badge badge-green",
    })
  })

  it("never shows an unconfirmed gateway as ready", () => {
    expect(gatewayBadge({ state: "stale", lastPollAt: "2027-01-15T07:00:00.000Z", pollers: [] }).className).toBe(
      "badge badge-amber",
    )
    expect(gatewayBadge({ state: "never", lastPollAt: null, pollers: [P3] }).label).toBe("No gateway has checked in")
    expect(gatewayBadge({ state: "unknown", lastPollAt: null, pollers: [P3] }).className).toBe("badge badge-gray")
  })
})

describe("readinessSummary", () => {
  it("counts a user as refused when any of their devices would be refused", () => {
    expect(readinessSummary({ counts: COUNTS, refusedUsers: 9 })).toEqual({ total: 15, admitted: 6, lockedOut: 9 })
  })

  it("never reports more refused users than users seen", () => {
    expect(readinessSummary({ counts: COUNTS, refusedUsers: 40 })).toEqual({ total: 15, admitted: 0, lockedOut: 15 })
  })
})

describe("canSelectMode", () => {
  const ready = (pollers: (typeof P3)[] | null) => ({ state: "confirmed" as const, lastPollAt: null, pollers })

  it("offers off, report and enforce in that order", () => {
    expect(MODE_OPTIONS.map((option) => option.mode)).toEqual(["off", "report", "enforce"])
  })

  it("allows enforce only when every recent gateway enforces and one polled recently", () => {
    expect(canSelectMode("off", "enforce", ready([P3]))).toBe(true)
    expect(canSelectMode("report", "enforce", ready([P44]))).toBe(true)
    expect(canSelectMode("off", "enforce", ready([P3, LEGACY]))).toBe(false)
    expect(canSelectMode("off", "enforce", ready([]))).toBe(false)
    expect(canSelectMode("off", "enforce", ready(null))).toBe(false)
    expect(canSelectMode("off", "enforce", { state: "stale", lastPollAt: null, pollers: [P3] })).toBe(false)
    expect(canSelectMode("off", "enforce", { state: "never", lastPollAt: null, pollers: [P3] })).toBe(false)
  })

  it("allows report only when every recent gateway supports report mode", () => {
    expect(canSelectMode("off", "report", ready([P44]))).toBe(true)
    expect(canSelectMode("enforce", "report", ready([P44]))).toBe(true)
    expect(canSelectMode("off", "report", ready([P44, P3]))).toBe(false)
    expect(canSelectMode("off", "report", ready([P44, LEGACY]))).toBe(false)
    expect(canSelectMode("off", "report", { state: "stale", lastPollAt: null, pollers: [P44] })).toBe(false)
  })

  it("always allows off and never the current mode", () => {
    expect(canSelectMode("enforce", "off", { state: "never", lastPollAt: null, pollers: null })).toBe(true)
    expect(canSelectMode("report", "report", ready([P44]))).toBe(false)
    expect(canSelectMode("off", "off", ready([P44]))).toBe(false)
  })
})

describe("needsOwnerStepUp", () => {
  it("is needed for every move down and never for a move up", () => {
    expect(needsOwnerStepUp("enforce", "report")).toBe(true)
    expect(needsOwnerStepUp("enforce", "off")).toBe(true)
    expect(needsOwnerStepUp("report", "off")).toBe(true)
    expect(needsOwnerStepUp("off", "report")).toBe(false)
    expect(needsOwnerStepUp("off", "enforce")).toBe(false)
    expect(needsOwnerStepUp("report", "enforce")).toBe(false)
  })
})

describe("modeBadge", () => {
  it("labels each mode with its own badge", () => {
    expect(modeBadge("off")).toEqual({ label: "Off", className: "badge badge-gray" })
    expect(modeBadge("report")).toEqual({ label: "Report only", className: "badge badge-amber" })
    expect(modeBadge("enforce")).toEqual({ label: "Enforced", className: "badge badge-green" })
  })
})

describe("wouldRefuseSummary", () => {
  it("names the users report mode would have refused, by reason, over the window", () => {
    expect(
      wouldRefuseSummary({
        windowDays: 7,
        users: 3,
        reasons: { noProof: 1, asserted: 2, attestationStale: 0, noMak: 1, machineProof: 0 },
      }),
    ).toEqual({
      headline: "3 users would have been refused at the console in the last 7 days.",
      reasons: [
        { label: "No device proof", users: 1 },
        { label: "Asserted, not attested", users: 2 },
        { label: "No machine attestation key", users: 1 },
      ],
    })
  })

  it("says so when nobody would have been refused", () => {
    expect(
      wouldRefuseSummary({
        windowDays: 7,
        users: 0,
        reasons: { noProof: 0, asserted: 0, attestationStale: 0, noMak: 0, machineProof: 0 },
      }),
    ).toEqual({ headline: "No user would have been refused at the console in the last 7 days.", reasons: [] })
  })

  it("uses the singular for one user", () => {
    expect(
      wouldRefuseSummary({
        windowDays: 7,
        users: 1,
        reasons: { noProof: 0, asserted: 0, attestationStale: 1, noMak: 0, machineProof: 0 },
      }).headline,
    ).toBe("1 user would have been refused at the console in the last 7 days.")
  })
})

describe("settingsErrorMessage", () => {
  it("explains a refusal without echoing server text", () => {
    expect(settingsErrorMessage("gateway_enforcement_unconfirmed")).toContain("gateway")
    expect(settingsErrorMessage("gateway_report_unconfirmed")).toContain("report mode")
    expect(settingsErrorMessage("owner_required")).toContain("owner")
    expect(settingsErrorMessage("password_required")).toContain("password")
    expect(settingsErrorMessage(undefined)).toBe("The setting could not be changed. Try again.")
    expect(settingsErrorMessage("constructor")).toBe("The setting could not be changed. Try again.")
  })
})

describe("BROWSER_SCOPE_NOTE", () => {
  it("says in one line that browsers are limited and device posture for the WebUI belongs to the identity provider", () => {
    expect(BROWSER_SCOPE_NOTE).toBe(
      "Browser sign-ins are not device-bound: they keep chat and sessions but not engine tools. On Enterprise, enforce device posture for the WebUI in your identity provider.",
    )
    expect(BROWSER_SCOPE_NOTE).not.toContain(String.fromCharCode(10))
  })
})

describe("webuiWarning", () => {
  it("warns only when Enterprise SSO has no dedicated WebUI client id", () => {
    expect(webuiWarning("missing")).toBe(
      "Enterprise SSO has no dedicated WebUI client ID, so the WebUI will be refused while this is on. Add one on the Identity Provider page.",
    )
    expect(webuiWarning("exempt")).toBeNull()
    expect(webuiWarning("not_configured")).toBeNull()
  })
})
