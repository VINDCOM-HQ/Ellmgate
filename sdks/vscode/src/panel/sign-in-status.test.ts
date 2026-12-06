import { describe, expect, it } from "bun:test"
import { SignInStatus } from "./sign-in-status"

function item() {
  const calls: string[] = []
  const target: SignInStatus.Item & { readonly calls: string[] } = {
    calls,
    text: "",
    tooltip: undefined,
    command: undefined,
    show: () => calls.push("show"),
    hide: () => calls.push("hide"),
  }
  return target
}

describe("SignInStatus.Indicator", () => {
  it("runs the Sign In command from the status bar", () => {
    const target = item()
    const indicator = new SignInStatus.Indicator(target)
    expect(target.text).toBe("$(account) Ellmgate: Sign in")
    expect(target.command).toBe("ellmgate.signIn")
    expect(indicator.shown).toBe(false)
  })

  it("shows only while sign-in is waiting", () => {
    const target = item()
    const indicator = new SignInStatus.Indicator(target)
    indicator.update(false)
    indicator.update(true)
    indicator.update(true)
    indicator.update(false)
    expect(target.calls).toEqual(["show", "hide"])
    expect(indicator.shown).toBe(false)
  })
})
