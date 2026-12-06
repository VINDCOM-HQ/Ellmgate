import { describe, expect, it } from "bun:test"
import { describeSessionAssurance, sessionAssuranceFailureText } from "./session-assurance-view"

const guidance = { text: "Add the auth_time optional claim.", link: "https://learn.microsoft.com/x" }

describe("describeSessionAssurance", () => {
  it("presents the identity provider level as the strongest without guidance", () => {
    const view = describeSessionAssurance({ data: { assurance: "idp_auth_time", provider: "entra", guidance } })
    expect(view.strong).toBe(true)
    expect(view.guidance).toBeNull()
    expect(view.title).toContain("sign-in time from your identity provider")
  })

  it("presents the engine-tracked fallback as working, with guidance to strengthen it", () => {
    const view = describeSessionAssurance({ data: { assurance: "engine_tracked", provider: "entra", guidance } })
    expect(view.strong).toBe(false)
    expect(view.summary).toContain("still enforced")
    expect(view.guidance).toEqual(guidance)
  })

  it("falls back to an unknown, non-blocking view for anything unexpected", () => {
    for (const input of [
      null,
      {},
      { data: { assurance: "other" } },
      { data: { assurance: "engine_tracked", guidance: { link: "javascript:alert(1)", text: "x" } } },
    ]) {
      const view = describeSessionAssurance(input)
      expect(view.strong, JSON.stringify(input)).toBe(false)
      expect(view.guidance?.link.startsWith("https://") ?? true).toBe(true)
    }
  })
})

describe("describeSessionAssurance — administrator controls", () => {
  it("surfaces a pending downgrade and the strict pin", () => {
    const view = describeSessionAssurance({
      data: {
        assurance: "idp_auth_time",
        provider: "entra",
        pinned: true,
        pendingDowngrade: { observations: 2, since: "2027-01-01T00:00:00.000Z" },
        guidance,
      },
    })
    expect(view.pinned).toBe(true)
    expect(view.pendingDowngrade).toEqual({ observations: 2, since: "2027-01-01T00:00:00.000Z" })
    expect(view.pendingText).toContain("2")
    expect(view.pendingText).toContain("never switches on its own")
  })

  it("defaults to no pin and nothing pending", () => {
    const view = describeSessionAssurance({ data: { assurance: "engine_tracked", provider: "okta", guidance } })
    expect(view.pinned).toBe(false)
    expect(view.pendingDowngrade).toBeNull()
    expect(view.pendingText).toBeNull()
  })
})

describe("describeSessionAssurance — an identity provider no agent has signed in through", () => {
  it("warns before strict mode is turned on for it", () => {
    const view = describeSessionAssurance({
      data: { assurance: "unknown", provider: "oidc", observed: false, pinned: false },
    })
    expect(view.observed).toBe(false)
    expect(view.unobservedWarning).toContain("No agent has signed in")
    expect(view.unobservedWarning).toContain("refuses every agent token")
  })

  it("shows no warning once an agent has signed in, or while strict mode is on", () => {
    expect(
      describeSessionAssurance({ data: { assurance: "idp_auth_time", provider: "oidc", observed: true } })
        .unobservedWarning,
    ).toBeNull()
    expect(
      describeSessionAssurance({ data: { assurance: "unknown", provider: "oidc", observed: false, pinned: true } })
        .unobservedWarning,
    ).toBeNull()
  })
})

describe("sessionAssuranceFailureText", () => {
  it("shows its own text for each conflict code", () => {
    expect(sessionAssuranceFailureText("session_assurance_pinned", "server text")).toContain("Strict mode is on")
    expect(sessionAssuranceFailureText("no_pending_downgrade", "server text")).toContain("no pending change")
    expect(sessionAssuranceFailureText("idp_auth_time_missing", "server text")).toContain("auth_time")
    expect(sessionAssuranceFailureText("idp_auth_time_unobserved", "server text")).toContain("acknowledgement")
    expect(sessionAssuranceFailureText("identity_provider_required", "server text")).toContain("identity provider")
  })

  it("keeps the fallback for any other refusal", () => {
    expect(sessionAssuranceFailureText("forbidden", "Only the owner can relax it")).toBe("Only the owner can relax it")
    expect(sessionAssuranceFailureText(null, "The change could not be saved.")).toBe("The change could not be saved.")
  })
})
