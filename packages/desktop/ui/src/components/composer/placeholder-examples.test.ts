import { describe, expect, test } from "bun:test"
import { PROMPT_EXAMPLE_COUNT, promptExampleKey } from "./placeholder"

describe("promptExampleKey", () => {
  test("maps indexes onto the one-based example keys and wraps around", () => {
    expect(promptExampleKey(0)).toBe("compose.idea.1")
    expect(promptExampleKey(PROMPT_EXAMPLE_COUNT - 1)).toBe(`compose.idea.${PROMPT_EXAMPLE_COUNT}`)
    expect(promptExampleKey(PROMPT_EXAMPLE_COUNT)).toBe("compose.idea.1")
    expect(promptExampleKey(-1)).toBe(`compose.idea.${PROMPT_EXAMPLE_COUNT}`)
  })
})
