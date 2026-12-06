import { describe, expect, test } from "bun:test"
import {
  effectiveInputModalities,
  modelReasoning,
  toInputModalities,
  withInputModalities,
} from "./model-input-modalities"

describe("toInputModalities", () => {
  test("returns the catalogue input modalities for a text-only model", () => {
    expect(toInputModalities({ modalities: { input: ["text"], output: ["text"] } })).toEqual(["text"])
  })

  test("keeps image and pdf input in a fixed order without duplicates", () => {
    expect(toInputModalities({ modalities: { input: ["pdf", "text", "image", "image"], output: ["text"] } })).toEqual([
      "text",
      "image",
      "pdf",
    ])
  })

  test("returns undefined when the catalogue does not know the model", () => {
    expect(toInputModalities(null)).toBeUndefined()
    expect(toInputModalities(undefined)).toBeUndefined()
    expect(toInputModalities({})).toBeUndefined()
  })

  test("returns undefined for malformed or empty modality lists rather than refusing every input", () => {
    expect(toInputModalities({ modalities: { input: "text" } })).toBeUndefined()
    expect(toInputModalities({ modalities: { input: [] } })).toBeUndefined()
    expect(toInputModalities({ modalities: { input: ["smell"] } })).toBeUndefined()
  })

  test("drops modality names outside the closed set", () => {
    expect(toInputModalities({ modalities: { input: ["text", "smell", "image"] } })).toEqual(["text", "image"])
  })
})

describe("withInputModalities", () => {
  const entry = { providerId: "fireworks-ai", modelId: "accounts/fireworks/models/glm-5p3" }

  test("adds known modalities without mutating the entry", () => {
    const result = withInputModalities(entry, ["text"])
    expect(result).toEqual({ ...entry, inputModalities: ["text"] })
    expect(entry).toEqual({ providerId: "fireworks-ai", modelId: "accounts/fireworks/models/glm-5p3" })
  })

  test("leaves the entry without modalities when the catalogue does not know them", () => {
    expect(withInputModalities(entry, undefined)).toEqual(entry)
  })
})

describe("effectiveInputModalities", () => {
  const catalogueText = { modalities: { input: ["text"], output: ["text"] } }

  test("takes the catalogue value when the admin has set no override", () => {
    expect(effectiveInputModalities({}, catalogueText)).toEqual(["text"])
    expect(effectiveInputModalities(undefined, catalogueText)).toEqual(["text"])
  })

  test("takes the admin override over the catalogue value, in the fixed order", () => {
    expect(effectiveInputModalities({ inputModalities: ["pdf", "image", "text"] }, catalogueText)).toEqual([
      "text",
      "image",
      "pdf",
    ])
  })

  test("gives a model the catalogue does not know the override", () => {
    expect(effectiveInputModalities({ inputModalities: ["text"] }, null)).toEqual(["text"])
    expect(effectiveInputModalities({}, null)).toBeUndefined()
  })

  test("ignores an unreadable override and keeps the catalogue value", () => {
    expect(effectiveInputModalities({ inputModalities: ["smell"] }, catalogueText)).toEqual(["text"])
    expect(effectiveInputModalities({ inputModalities: [] }, catalogueText)).toEqual(["text"])
    expect(effectiveInputModalities({ inputModalities: "image" }, catalogueText)).toEqual(["text"])
  })
})

describe("modelReasoning", () => {
  test("returns the admin's reasoning flag, true or false", () => {
    expect(modelReasoning({ reasoning: true })).toBe(true)
    expect(modelReasoning({ reasoning: false })).toBe(false)
  })

  test("returns undefined when the flag is unset or unreadable, so the gateway keeps its model id rule", () => {
    expect(modelReasoning({})).toBeUndefined()
    expect(modelReasoning(undefined)).toBeUndefined()
    expect(modelReasoning({ reasoning: "yes" })).toBeUndefined()
  })
})
