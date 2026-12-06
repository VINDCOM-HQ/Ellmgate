import { describe, expect, it } from "bun:test"
import {
  BASIC_MODEL_OPTION_KEYS,
  advancedModelOptions,
  basicModelOptions,
  hasAdvancedModelOptions,
  keepStoredAdvancedModelOptions,
} from "./model-option-editions.ts"

describe("model option editions", () => {
  it("names the Community model options", () => {
    expect([...BASIC_MODEL_OPTION_KEYS].sort()).toEqual(["inputModalities", "isSmallModel", "reasoning"])
  })

  it("splits options into basic and advanced without changing the input", () => {
    const options = Object.freeze({ reasoning: true, maxOutputTokens: 10, isSmallModel: true, topP: 0.5 })
    expect(basicModelOptions(options)).toEqual({ reasoning: true, isSmallModel: true })
    expect(advancedModelOptions(options)).toEqual({ maxOutputTokens: 10, topP: 0.5 })
    expect(hasAdvancedModelOptions(options)).toBe(true)
    expect(hasAdvancedModelOptions({ reasoning: false })).toBe(false)
  })

  it("keeps stored advanced options and takes only basic options from the submission", () => {
    expect(
      keepStoredAdvancedModelOptions(
        { maxOutputTokens: 4096, reasoning: true, inputModalities: ["text"] },
        { reasoning: false, maxOutputTokens: 1 },
      ),
    ).toEqual({ maxOutputTokens: 4096, reasoning: false })
  })
})
