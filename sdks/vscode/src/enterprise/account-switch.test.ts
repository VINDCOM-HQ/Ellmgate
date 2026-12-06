import { describe, expect, it } from "bun:test"
import { AccountSwitch } from "./account-switch"

describe("AccountSwitch.isSwitch", () => {
  it("is not a switch on the first sign-in of this window", () => {
    expect(AccountSwitch.isSwitch(null, "user-a")).toBe(false)
  })

  it("is not a switch when the same person signs in again", () => {
    expect(AccountSwitch.isSwitch("user-a", "user-a")).toBe(false)
  })

  it("is a switch when a different person signs in", () => {
    expect(AccountSwitch.isSwitch("user-a", "user-b")).toBe(true)
  })

  it("treats a sign-in without a subject as a switch so nothing carries over", () => {
    expect(AccountSwitch.isSwitch("user-a", "")).toBe(true)
    expect(AccountSwitch.isSwitch("", "")).toBe(true)
  })
})
