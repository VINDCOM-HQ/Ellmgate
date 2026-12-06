import { describe, expect, it } from "bun:test"
import { PersonaPermissionInput } from "./persona-permission"

describe("persona permission input", () => {
  it("accepts the four policy actions, flat or per pattern", () => {
    const parsed = PersonaPermissionInput.safeParse({
      "*": "allow",
      edit: { "*.md": "ask_allow_session", "*.ts": "ask" },
      bash: "deny",
    })
    expect(parsed.success).toBe(true)
  })

  it("refuses an unknown action, the retired always name or an empty key", () => {
    for (const permission of [
      { edit: "always" },
      { edit: "askAllowAlways" },
      { edit: { "*": "sometimes" } },
      { "": "allow" },
      { edit: { "": "allow" } },
      { edit: 1 },
    ]) {
      expect(PersonaPermissionInput.safeParse(permission).success).toBe(false)
    }
  })
})
