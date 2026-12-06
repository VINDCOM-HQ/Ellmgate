import { describe, expect, it } from "bun:test"
import { interactiveChatReasoningEffort } from "./interactive-reasoning-effort"

describe("interactiveChatReasoningEffort", () => {
  it("defaults interactive chat to minimal for faster first tokens", () => {
    expect(interactiveChatReasoningEffort()).toBe("minimal")
  })
})
