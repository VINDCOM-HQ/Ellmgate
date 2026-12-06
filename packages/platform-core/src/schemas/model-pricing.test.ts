import { describe, expect, it } from "bun:test"
import { ModelPricing } from "./model-pricing"

describe("ModelPricing.OverrideInput", () => {
  it("keeps omitted cache rates omitted instead of defaulting them to zero", () => {
    const parsed = ModelPricing.OverrideInput.parse({ inputPerMillion: 3, outputPerMillion: 15 })
    expect(parsed).toEqual({ inputPerMillion: 3, outputPerMillion: 15 })
    expect("cacheReadPerMillion" in parsed).toBe(false)
    expect("cacheWritePerMillion" in parsed).toBe(false)
  })

  it("accepts an explicit zero for a free model", () => {
    expect(
      ModelPricing.OverrideInput.parse({
        inputPerMillion: 0,
        outputPerMillion: 0,
        cacheReadPerMillion: 0,
        cacheWritePerMillion: 0,
      }),
    ).toEqual({ inputPerMillion: 0, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 })
  })

  it("refuses negative, non-finite, missing and unknown fields", () => {
    for (const body of [
      { inputPerMillion: -1, outputPerMillion: 1 },
      { inputPerMillion: Number.POSITIVE_INFINITY, outputPerMillion: 1 },
      { outputPerMillion: 1 },
      { inputPerMillion: 1, outputPerMillion: 1, currency: "AUD" },
    ]) {
      expect(ModelPricing.OverrideInput.safeParse(body).success).toBe(false)
    }
  })
})
