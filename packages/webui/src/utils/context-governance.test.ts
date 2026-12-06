import { describe, expect, it } from "bun:test"
import fixtures from "../../../platform-core/src/schemas/context-policy-fixtures.json"
import {
  COMPACTED_NOTICE,
  CONTEXT_OVERFLOW_CODE,
  CONTEXT_OVERFLOW_MESSAGE,
  isContextOverflowCode,
} from "./context-governance"

describe("context governance copy", () => {
  it("matches the shared fixture messages", () => {
    expect(CONTEXT_OVERFLOW_MESSAGE).toBe(fixtures.messages.overflow)
    expect(COMPACTED_NOTICE).toBe(fixtures.messages.compacted)
  })

  it("recognises only the overflow code", () => {
    expect(CONTEXT_OVERFLOW_CODE).toBe("context_length_exceeded")
    expect(isContextOverflowCode("context_length_exceeded")).toBe(true)
    expect(isContextOverflowCode("rate_limit_exceeded")).toBe(false)
    expect(isContextOverflowCode(undefined)).toBe(false)
  })
})
