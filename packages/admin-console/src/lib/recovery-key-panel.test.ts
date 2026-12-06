import { describe, expect, it } from "bun:test"
import { errorEnvelope } from "@vindcom/platform-core/http/error-body"
import { RecoveryKeyPanelView } from "./recovery-key-panel"

const configured: RecoveryKeyPanelView.Status = {
  configured: true,
  kid: "rk-1",
  source: "generated",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  rotatedFromKid: null,
}

describe("RecoveryKeyPanelView", () => {
  it("offers generate or rotate only to the owner", () => {
    expect(RecoveryKeyPanelView.actionFor({ configured: false }, true)).toBe("generate")
    expect(RecoveryKeyPanelView.actionFor(configured, true)).toBe("rotate")
    expect(RecoveryKeyPanelView.actionFor({ configured: false }, false)).toBe("none")
    expect(RecoveryKeyPanelView.actionFor(configured, false)).toBe("none")
    expect(RecoveryKeyPanelView.actionFor(null, true)).toBe("none")
  })

  it("sends the password the owner entered with generate and rotate", () => {
    expect(RecoveryKeyPanelView.steppedUpBody({}, "owner-password-value")).toEqual({
      password: "owner-password-value",
    })
    expect(RecoveryKeyPanelView.steppedUpBody({ rotation: { kid: "rk-2" } }, "owner-password-value")).toEqual({
      rotation: { kid: "rk-2" },
      password: "owner-password-value",
    })
    expect(RecoveryKeyPanelView.steppedUpBody({}, "")).toEqual({})
  })

  it("shows the server's step-up refusal", () => {
    const refusal = errorEnvelope({
      status: 400,
      code: "password_required",
      message: "Re-enter your password to confirm this action.",
    })
    expect(RecoveryKeyPanelView.refusalMessage(refusal)).toBe("Re-enter your password to confirm this action.")
    expect(RecoveryKeyPanelView.refusalMessage(null)).toBe("The recovery key action failed.")
  })
})
