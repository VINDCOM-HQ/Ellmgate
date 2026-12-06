import { describe, expect, it } from "bun:test"
import { elapsedLabel } from "./turn-timing"

describe("elapsedLabel", () => {
  it("measures the span between two RFC 3339 timestamps", () => {
    expect(elapsedLabel("2026-11-17T01:30:00.000Z", "2026-11-17T01:30:42.000Z", "en")).toBe("42s")
  })

  it("switches to minutes past one minute", () => {
    expect(elapsedLabel("2026-11-17T01:30:00Z", "2026-11-17T01:32:05Z", "en")).toBe("2m, 5s")
  })
})
