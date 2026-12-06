import { describe, expect, it } from "bun:test"

describe("agent config section contract", () => {
  it("ships types only, with no runtime values in the Community tree", async () => {
    const mod: Record<string, unknown> = await import("./agent-config-sections")
    expect(Object.keys(mod)).toEqual([])
  })
})
