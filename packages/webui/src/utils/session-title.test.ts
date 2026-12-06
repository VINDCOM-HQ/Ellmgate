import { describe, expect, it } from "bun:test"
import { formatSessionTitleForDisplay } from "./session-title"

describe("formatSessionTitleForDisplay", () => {
  it("strips Ellmgate default ISO suffix", () => {
    expect(formatSessionTitleForDisplay("New session - 2026-04-13T20:39:22.328Z")).toBe("New session")
  })

  it("leaves conversational titles unchanged", () => {
    expect(formatSessionTitleForDisplay("Greeting conversation")).toBe("Greeting conversation")
  })

  it("strips child session prefix pattern", () => {
    expect(formatSessionTitleForDisplay("Child session - 2026-04-13T20:39:22.328Z")).toBe("Child session")
  })
})
