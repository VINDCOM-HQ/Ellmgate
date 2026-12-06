import { describe, expect, it } from "bun:test"
import { devicePromptText, remainingLabel } from "./device-prompt"

const PROMPT = {
  userCode: "WDJB-MJHT",
  verificationUri: "https://microsoft.com/devicelogin",
  verificationUriComplete: null,
  idpHost: "microsoft.com",
  expiresAtMs: 1_800_000_900_000,
  reason: "VS Code is connected to a remote machine, and its sign-in port cannot be forwarded to your browser.",
}

describe("remainingLabel", () => {
  it("counts down in minutes and seconds", () => {
    expect(remainingLabel(900_000)).toBe("15:00")
    expect(remainingLabel(61_500)).toBe("1:01")
    expect(remainingLabel(9_000)).toBe("0:09")
    expect(remainingLabel(0)).toBe("0:00")
    expect(remainingLabel(-5_000)).toBe("0:00")
  })
})

describe("devicePromptText", () => {
  it("leads with the code and the identity provider host, with the countdown and a phishing warning", () => {
    const text = devicePromptText(PROMPT, 1_800_000_000_500)
    expect(text.message).toContain("WDJB-MJHT")
    expect(text.message).toContain("microsoft.com")
    expect(text.message).toContain("14:59")
    expect(text.message).toContain("never enter a code someone else sent you")
    expect(text.action).toBe("Copy code and open microsoft.com")
    expect(text.offer).toContain(PROMPT.reason)
    expect(text.offer).toContain("WDJB-MJHT")
    expect(text.offer).toContain("microsoft.com")
  })

  it("says when the code has expired", () => {
    expect(devicePromptText(PROMPT, PROMPT.expiresAtMs + 1).message).toContain("expired")
  })

  it("opens the complete link only when the provider gave one on the same origin", () => {
    expect(devicePromptText(PROMPT, 0).openUrl).toBe("https://microsoft.com/devicelogin")
    const complete = { ...PROMPT, verificationUriComplete: "https://microsoft.com/devicelogin?code=WDJB-MJHT" }
    expect(devicePromptText(complete, 0).openUrl).toBe("https://microsoft.com/devicelogin?code=WDJB-MJHT")
  })
})
