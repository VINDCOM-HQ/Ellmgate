import { describe, expect, it } from "bun:test"
import { ConfigTransform } from "./config-transform"

describe("ConfigTransform.normalizeProviderId", () => {
  it("maps Fireworks friendly names to the models.dev id", () => {
    for (const alias of ["fireworks", "Fireworks AI", "fireworks.ai", " FIREWORKS "]) {
      expect(ConfigTransform.normalizeProviderId(alias)).toBe("fireworks-ai")
    }
  })

  it("passes the canonical Fireworks id through unchanged", () => {
    expect(ConfigTransform.normalizeProviderId("fireworks-ai")).toBe("fireworks-ai")
  })
})
