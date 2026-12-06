import { describe, expect, it } from "bun:test"
import { Reauthentication } from "./reauthentication"

describe("Reauthentication.outcome", () => {
  it("asks for another sign-in after an expired session, fresh or not", () => {
    expect(Reauthentication.outcome("session_expired", false)).toBe("sign_in_again")
    expect(Reauthentication.outcome("session_expired", true)).toBe("sign_in_again")
  })

  it("forces one interactive sign-in when the engine first asks for re-authentication", () => {
    expect(Reauthentication.outcome("reauthentication_required", false)).toBe("sign_in_again")
  })

  it("stops only when an interactive sign-in handed over as interactive is still refused", () => {
    expect(Reauthentication.outcome("reauthentication_required", true)).toBe("sign_in_not_accepted")
  })

  it("reads only the engine's two codes", () => {
    expect(Reauthentication.code({ code: "reauthentication_required", reason: "interactive_sign_in_required" })).toBe(
      "reauthentication_required",
    )
    expect(Reauthentication.code({ code: "session_expired", reason: "idle" })).toBe("session_expired")
    expect(Reauthentication.code({ code: "idp_missing_auth_time" })).toBeNull()
    expect(Reauthentication.code({ code: "enrollment_revoked" })).toBeNull()
    expect(Reauthentication.code("session_expired")).toBeNull()
    expect(Reauthentication.code(null)).toBeNull()
  })

  it("explains the dead end generically and points to IT", () => {
    expect(Reauthentication.SIGN_IN_NOT_ACCEPTED_MESSAGE).toBe(
      "Ellmgate still can't accept your sign-in after you signed in again. Ask IT to check your organisation's sign-in provider settings for Ellmgate.",
    )
  })
})

describe("Reauthentication.handOffBody", () => {
  it("marks only a hand-off right after an interactive sign-in as interactive", () => {
    const client = { agentType: "desktop", agentVersion: "1.2.3" }
    expect(Reauthentication.handOffBody("id-token", client, true)).toEqual({
      bearer: "id-token",
      agentType: "desktop",
      agentVersion: "1.2.3",
      interactive: true,
    })
    expect(Reauthentication.handOffBody("id-token", client, false)).toEqual({
      bearer: "id-token",
      agentType: "desktop",
      agentVersion: "1.2.3",
    })
  })

  it("carries the authentication time read from the ID token, never from the access token", () => {
    const client = { agentType: "vscode", agentVersion: "1.2.3" }
    const authenticatedAt = Reauthentication.authenticatedAtOf({ sub: "u", auth_time: 1_794_879_000 })
    expect(authenticatedAt).toBe("2026-11-17T01:30:00.000Z")
    expect(Reauthentication.handOffBody("access-token", client, true, authenticatedAt)).toEqual({
      bearer: "access-token",
      agentType: "vscode",
      agentVersion: "1.2.3",
      interactive: true,
      authenticatedAt: "2026-11-17T01:30:00.000Z",
    })
    expect(Reauthentication.authenticatedAtOf({ auth_time: "1794879000" })).toBeUndefined()
    expect(Reauthentication.authenticatedAtOf(null)).toBeUndefined()
  })
})

describe("Reauthentication.signOutQuery", () => {
  it("names why the session ended, and nothing else", () => {
    expect(Reauthentication.signOutQuery()).toEqual({})
    expect(Reauthentication.signOutQuery("idp_refused")).toEqual({ endReason: "idp_refused" })
    expect(Reauthentication.signOutQuery("signed_out")).toEqual({ endReason: "signed_out" })
    expect(Reauthentication.EndReason.options).toEqual(["signed_out", "idp_refused"])
  })

  it("targets the engine sign-out command", () => {
    expect(Reauthentication.SIGN_OUT_PATH).toBe("/api/v1/sign-in")
  })
})
