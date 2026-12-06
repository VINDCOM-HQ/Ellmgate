import { describe, expect, test } from "bun:test"
import { DateTime } from "luxon"
import { modelId, newestPerFamily, presentName, resolveVisibility, withRecent } from "./catalog"

const now = DateTime.fromISO("2026-06-01")
const model = (id: string, family: string | undefined, releaseDate: string, provider = "p") => ({
  id,
  family,
  releaseDate,
  provider: { id: provider },
})

describe("newestPerFamily", () => {
  test("keeps the newest fresh model per provider family", () => {
    const picks = newestPerFamily(
      [
        model("a1", "a", "2026-03-01"),
        model("a2", "a", "2026-05-01"),
        model("old", "b", "2024-01-01"),
        model("q1", "a", "2026-04-01", "q"),
        model("nofamily", undefined, "2026-05-20"),
      ],
      now,
    )
    expect(picks).toEqual([
      { providerId: "p", modelId: "a2" },
      { providerId: "q", modelId: "q1" },
    ])
  })
})

describe("presentName", () => {
  test("strips the latest tag", () => {
    expect(presentName("GPT (latest)")).toEqual({ name: "GPT", latest: true })
    expect(presentName("Claude")).toEqual({ name: "Claude", latest: false })
  })
})

describe("resolveVisibility", () => {
  test("explicit choice wins, then latest, then undated models", () => {
    expect(resolveVisibility({ explicit: "hide", latest: true, releaseDate: undefined })).toBe(false)
    expect(resolveVisibility({ explicit: "show", latest: false, releaseDate: "2020-01-01" })).toBe(true)
    expect(resolveVisibility({ explicit: undefined, latest: true, releaseDate: "2020-01-01" })).toBe(true)
    expect(resolveVisibility({ explicit: undefined, latest: false, releaseDate: "2020-01-01" })).toBe(false)
    expect(resolveVisibility({ explicit: undefined, latest: false, releaseDate: "not a date" })).toBe(true)
    expect(resolveVisibility({ explicit: undefined, latest: false, releaseDate: undefined })).toBe(true)
  })
})

describe("withRecent", () => {
  test("moves the model to the front, dedupes and caps", () => {
    const key = (modelId: string) => ({ providerId: "p", modelId })
    const list = ["a", "b", "c", "d", "e"].map(key)
    expect(withRecent(list, key("c")).map((x) => x.modelId)).toEqual(["c", "a", "b", "d", "e"])
    expect(withRecent(list, key("z")).map((x) => x.modelId)).toEqual(["z", "a", "b", "c", "d"])
    expect(modelId(key("x"))).toBe("p:x")
  })
})
