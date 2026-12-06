import { describe, expect, it } from "bun:test"

import { resolveProviderIconId } from "./resolve-provider-icon"

describe("resolveProviderIconId", () => {
  it("returns known provider ids", () => {
    expect(resolveProviderIconId("openai")).toBe("openai")
    expect(resolveProviderIconId("anthropic")).toBe("anthropic")
  })

  it("trims whitespace", () => {
    expect(resolveProviderIconId("  openai  ")).toBe("openai")
  })

  it("returns null for unknown or empty ids", () => {
    expect(resolveProviderIconId("not-a-real-provider")).toBeNull()
    expect(resolveProviderIconId("")).toBeNull()
    expect(resolveProviderIconId(null)).toBeNull()
  })
})
