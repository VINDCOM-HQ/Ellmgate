import { describe, expect, test } from "bun:test"
import { classifyPageKey, excerptLines } from "./page-input"

const base = {
  key: "a",
  modifier: false,
  focus: undefined,
  focusIsPrompt: false,
  dialogOpen: false,
  blocked: false,
}

describe("classifyPageKey", () => {
  test("focuses the prompt for printable keys", () => {
    expect(classifyPageKey(base)).toBe("focus-prompt")
  })

  test("ignores keys typed into editable controls", () => {
    expect(classifyPageKey({ ...base, focus: { tagName: "INPUT", editable: false, guarded: false } })).toBe("ignore")
    expect(classifyPageKey({ ...base, focus: { tagName: "DIV", editable: true, guarded: false } })).toBe("ignore")
    expect(classifyPageKey({ ...base, focus: { tagName: "DIV", editable: false, guarded: true } })).toBe("ignore")
  })

  test("ignores keys while a dialog is open", () => {
    expect(classifyPageKey({ ...base, dialogOpen: true })).toBe("ignore")
  })

  test("blurs the prompt on Escape", () => {
    expect(classifyPageKey({ ...base, key: "Escape", focusIsPrompt: true })).toBe("blur-prompt")
    expect(classifyPageKey({ ...base, focusIsPrompt: true })).toBe("ignore")
  })

  test("treats paging keys as scroll gestures", () => {
    expect(classifyPageKey({ ...base, key: "PageDown" })).toBe("scroll-gesture")
    expect(classifyPageKey({ ...base, key: "End" })).toBe("scroll-gesture")
  })

  test("ignores modified, non-printable and blocked keys", () => {
    expect(classifyPageKey({ ...base, modifier: true })).toBe("ignore")
    expect(classifyPageKey({ ...base, key: "ArrowUp" })).toBe("ignore")
    expect(classifyPageKey({ ...base, key: "Unidentified" })).toBe("ignore")
    expect(classifyPageKey({ ...base, blocked: true })).toBe("ignore")
  })
})

describe("excerptLines", () => {
  const text = ["one", "two", "three", "four"].join("\n")

  test("returns at most the first two selected lines", () => {
    expect(excerptLines(text, 2, 4)).toBe("two\nthree")
  })

  test("normalises reversed ranges", () => {
    expect(excerptLines(text, 3, 1)).toBe("one\ntwo")
  })

  test("is undefined without content or past the end", () => {
    expect(excerptLines(undefined, 1, 2)).toBeUndefined()
    expect(excerptLines(text, 10, 12)).toBeUndefined()
  })
})
