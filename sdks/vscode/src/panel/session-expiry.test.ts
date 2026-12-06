import { describe, expect, it } from "bun:test"
import { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import {
  forceFreshSignIn,
  handleReauthentication,
  isSessionExpiredEvent,
  isSessionExpiredReply,
  sessionExpiryCode,
} from "./session-expiry"

function refusal(status: number, code: string): string {
  return JSON.stringify({ error: { code, message: "m", status } })
}

describe("engine session expiry", () => {
  it("recognises the engine event and the 401 session_expired answer only", () => {
    expect(isSessionExpiredEvent("sign_in.expired")).toBe(true)
    expect(isSessionExpiredEvent("session.expired")).toBe(false)
    expect(isSessionExpiredEvent("session.changed")).toBe(false)
    expect(isSessionExpiredReply(401, refusal(401, "session_expired"))).toBe(true)
    expect(isSessionExpiredReply(401, "Sign in to access local sessions")).toBe(false)
    expect(isSessionExpiredReply(403, refusal(401, "session_expired"))).toBe(false)
    expect(isSessionExpiredReply(401, "x".repeat(5000))).toBe(false)
  })
})

describe("forceFreshSignIn", () => {
  it("drops the stored tokens and bearer, then asks for an interactive fresh sign-in, even if a step fails", async () => {
    const steps: string[] = []
    await forceFreshSignIn({
      dropBearer: () => void steps.push("drop-bearer"),
      clearStoredTokens: async () => {
        steps.push("clear-tokens")
        throw new Error("secret storage unavailable")
      },
      requireFreshSignIn: () => void steps.push("require-fresh"),
      askToSignIn: () => void steps.push("ask"),
    })
    expect(steps).toEqual(["drop-bearer", "clear-tokens", "require-fresh", "ask"])
  })

  it("treats reauthentication_required like session_expired", () => {
    expect(isSessionExpiredReply(401, refusal(401, "reauthentication_required"))).toBe(true)
  })
})

describe("sessionExpiryCode", () => {
  it("reads every engine re-authentication code from a 401 answer only", () => {
    expect(sessionExpiryCode(401, refusal(401, "session_expired"))).toBe("session_expired")
    expect(sessionExpiryCode(401, refusal(401, "reauthentication_required"))).toBe("reauthentication_required")
    expect(sessionExpiryCode(401, refusal(401, "idp_missing_auth_time"))).toBeNull()
    expect(sessionExpiryCode(403, refusal(401, "session_expired"))).toBeNull()
    expect(sessionExpiryCode(401, "not json")).toBeNull()
    expect(sessionExpiryCode(401, JSON.stringify({ code: "session_expired" }))).toBeNull()
  })
})

describe("handleReauthentication", () => {
  function recorder() {
    const steps: string[] = []
    return {
      steps,
      actions: {
        dropBearer: () => void steps.push("drop-bearer"),
        clearStoredTokens: async () => void steps.push("clear-tokens"),
        requireFreshSignIn: () => void steps.push("require-fresh"),
        askToSignIn: () => void steps.push("ask"),
        explainSignInNotAccepted: (message: string) => void steps.push(`explain:${message}`),
      },
    }
  }

  it("forces a fresh interactive sign-in after an expiry", async () => {
    const { steps, actions } = recorder()
    await handleReauthentication("session_expired", true, actions)
    expect(steps).toEqual(["drop-bearer", "clear-tokens", "require-fresh", "ask"])
  })

  it("stops and explains when a fresh sign-in is still refused for a missing sign-in time", async () => {
    const { steps, actions } = recorder()
    await handleReauthentication("reauthentication_required", true, actions)
    expect(steps).toEqual(["drop-bearer", "clear-tokens", `explain:${Reauthentication.SIGN_IN_NOT_ACCEPTED_MESSAGE}`])
  })
})
