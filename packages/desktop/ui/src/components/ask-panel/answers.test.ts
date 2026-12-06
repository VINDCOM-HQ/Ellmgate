import { describe, expect, test } from "bun:test"
import {
  addChoice,
  choicesAt,
  chooseOnly,
  completeSheet,
  isSingleShot,
  replaceAt,
  summarizeChoices,
  toggleChoice,
} from "./answers"

describe("question dock answers", () => {
  test("replaceAt copies and fills gaps without touching the source", () => {
    const source = ["a"]
    const next = replaceAt(source, 2, "c")
    expect(next.length).toBe(3)
    expect(next[0]).toBe("a")
    expect(next[1]).toBeUndefined()
    expect(next[2]).toBe("c")
    expect(source).toEqual(["a"])
  })

  test("chooseOnly replaces the answer for one question", () => {
    expect(chooseOnly([["x", "y"]], 0, "z")).toEqual([["z"]])
  })

  test("toggleChoice adds then removes a label", () => {
    const once = toggleChoice([], 1, "red")
    expect(choicesAt(once, 1)).toEqual(["red"])
    expect(choicesAt(toggleChoice(once, 1, "red"), 1)).toEqual([])
  })

  test("addChoice ignores duplicates", () => {
    const sheet = addChoice([["a"]], 0, "b")
    expect(sheet).toEqual([["a", "b"]])
    expect(addChoice(sheet, 0, "a")).toEqual([["a", "b"]])
  })

  test("completeSheet pads unanswered questions with empty answers", () => {
    expect(completeSheet(3, [["a"]])).toEqual([["a"], [], []])
  })

  test("isSingleShot is true only for one non-multiple question", () => {
    expect(isSingleShot([{}])).toBe(true)
    expect(isSingleShot([{ allowMultiple: true }])).toBe(false)
    expect(isSingleShot([{}, {}])).toBe(false)
  })

  test("summarizeChoices joins with commas", () => {
    expect(summarizeChoices([["a", "b"]], 0)).toBe("a, b")
    expect(summarizeChoices([], 4)).toBe("")
  })
})
