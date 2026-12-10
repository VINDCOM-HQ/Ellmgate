import { describe, expect, it } from "bun:test"
import { savablePolicyRules } from "./policy-rule-validation"

describe("savablePolicyRules actions", () => {
  it("saves a legacy ask_allow_session rule as ask", () => {
    const [saved] = savablePolicyRules("tool", [{ permission: "webfetch", pattern: "*", action: "ask_allow_session" }])
    expect(saved?.action).toBe("ask")
  })

  it("keeps ask every time", () => {
    const [saved] = savablePolicyRules("tool", [{ permission: "webfetch", pattern: "*", action: "ask_every_time" }])
    expect(saved?.action).toBe("ask_every_time")
  })

  it("refuses an unknown action naming the four actions", () => {
    expect(() => savablePolicyRules("tool", [{ permission: "webfetch", pattern: "*", action: "maybe" }])).toThrow()
  })
})
