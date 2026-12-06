import { describe, expect, it } from "bun:test"
import { startupDependencyBypassEnabled } from "./startup-flags"

describe("startupDependencyBypassEnabled", () => {
  it("defaults to disabled", () => {
    expect(startupDependencyBypassEnabled({})).toBe(false)
  })

  it("enables bypass for true/1 values", () => {
    expect(startupDependencyBypassEnabled({ ADMIN_CONSOLE_STARTUP_SKIP_DEPS: "true" })).toBe(true)
    expect(startupDependencyBypassEnabled({ ADMIN_CONSOLE_STARTUP_SKIP_DEPS: "1" })).toBe(true)
    expect(startupDependencyBypassEnabled({ ADMIN_CONSOLE_STARTUP_SKIP_DEPS: " TRUE " })).toBe(true)
  })

  it("keeps bypass disabled for falsey/other values", () => {
    expect(startupDependencyBypassEnabled({ ADMIN_CONSOLE_STARTUP_SKIP_DEPS: "false" })).toBe(false)
    expect(startupDependencyBypassEnabled({ ADMIN_CONSOLE_STARTUP_SKIP_DEPS: "0" })).toBe(false)
    expect(startupDependencyBypassEnabled({ ADMIN_CONSOLE_STARTUP_SKIP_DEPS: "no" })).toBe(false)
  })
})
