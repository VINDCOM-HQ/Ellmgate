import { describe, expect, it } from "bun:test"
import {
  CATEGORIES,
  CATEGORY_IDS,
  CategoryInput,
  CategoryListInput,
  categoryDefinition,
  normaliseCategoryId,
  normaliseCategoryIds,
} from "./categories"

describe("category ids", () => {
  it("normalises case and whitespace only", () => {
    expect(normaliseCategoryId("torrents")).toBeNull()
    expect(normaliseCategoryId("hate-speech")).toBeNull()
    expect(normaliseCategoryId(" Adult ")).toBe("adult")
  })

  it("rejects unknown ids", () => {
    expect(normaliseCategoryId("news")).toBeNull()
    expect(CategoryInput.safeParse("news").success).toBe(false)
    expect(CategoryInput.safeParse("torrents").success).toBe(false)
  })

  it("dedupes, drops unknown values and keeps the canonical order", () => {
    expect(normaliseCategoryIds(["Extremism", "torrents", "piracy", "adult", "bogus"])).toEqual([
      "adult",
      "piracy",
      "extremism",
    ])
    expect(CategoryListInput.parse(["social-media", "Piracy"])).toEqual(["social-media", "piracy"])
    expect(CategoryListInput.parse(["social-media", "torrents"])).toEqual(["social-media"])
  })

  it("defines every category with a label and marks the curated-only ones as limited", () => {
    expect(CATEGORIES.map((category) => category.id)).toEqual([...CATEGORY_IDS])
    expect(CATEGORIES.filter((category) => category.limited).map((category) => category.id)).toEqual([
      "piracy",
      "extremism",
      "drugs",
      "weapons",
    ])
    expect(categoryDefinition("adult").help).toContain("adult dating")
  })
})
