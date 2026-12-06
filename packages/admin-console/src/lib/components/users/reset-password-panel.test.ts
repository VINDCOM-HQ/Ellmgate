import { describe, expect, it } from "bun:test"
import { ResetPasswordPanelModel } from "./reset-password-panel"

describe("ResetPasswordPanelModel.toastMessage", () => {
  it("says the user was signed out everywhere when every revocation succeeded", () => {
    expect(ResetPasswordPanelModel.toastMessage("Bob", {})).toBe(
      "Password reset for Bob. They have been signed out everywhere.",
    )
  })

  it("never claims a full sign-out when a revocation failed", () => {
    for (const flags of [{ sessionRevocationFailed: true }, { refreshTokenRevocationFailed: true }]) {
      const message = ResetPasswordPanelModel.toastMessage("Bob", flags)
      expect(message).not.toContain("signed out everywhere")
      expect(message).toBe(
        "Password reset for Bob. Their old credentials no longer work, but some sessions could not be ended immediately.",
      )
    }
  })
})

describe("ResetPasswordPanelModel.revocationIncomplete", () => {
  it("is true only when a revocation failed", () => {
    expect(ResetPasswordPanelModel.revocationIncomplete({})).toBe(false)
    expect(ResetPasswordPanelModel.revocationIncomplete({ sessionRevocationFailed: true })).toBe(true)
    expect(ResetPasswordPanelModel.revocationIncomplete({ refreshTokenRevocationFailed: true })).toBe(true)
  })
})

describe("ResetPasswordPanelModel.clearClipboardIfUnchanged", () => {
  function clipboard(initial: string, options: { readRefused?: boolean } = {}) {
    const state = { value: initial, writes: [] as string[] }
    return {
      state,
      api: {
        readText: async () => {
          if (options.readRefused) throw new Error("NotAllowedError")
          return state.value
        },
        writeText: async (value: string) => {
          state.writes.push(value)
          state.value = value
        },
      },
    }
  }

  it("clears the clipboard while it still holds the temporary password", async () => {
    const board = clipboard("Temp-Secret-Value-1234")
    await ResetPasswordPanelModel.clearClipboardIfUnchanged(board.api, "Temp-Secret-Value-1234")
    expect(board.state.writes).toEqual([""])
  })

  it("leaves something the admin copied since alone", async () => {
    const board = clipboard("something else")
    await ResetPasswordPanelModel.clearClipboardIfUnchanged(board.api, "Temp-Secret-Value-1234")
    expect(board.state.writes).toEqual([])
  })

  it("gives up quietly when the browser refuses to read the clipboard", async () => {
    const board = clipboard("Temp-Secret-Value-1234", { readRefused: true })
    await ResetPasswordPanelModel.clearClipboardIfUnchanged(board.api, "Temp-Secret-Value-1234")
    expect(board.state.writes).toEqual([])
  })
})

describe("ResetPasswordPanelModel timings", () => {
  it("shows the password for two minutes and clears the clipboard after one", () => {
    expect(ResetPasswordPanelModel.SHOWN_FOR_MS).toBe(120_000)
    expect(ResetPasswordPanelModel.CLIPBOARD_CLEAR_MS).toBe(60_000)
  })
})
