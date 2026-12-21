import { describe, expect, test } from "bun:test"
import {
  chordArrow,
  toSections,
  hasCommandModifier,
  isSubmitKey,
  matchItems,
  movesSelection,
  scrollOffsetFor,
} from "./list-model"

describe("matchItems", () => {
  test("returns every item for an empty query", () => {
    expect(matchItems(["b", "a"], "")).toEqual(["b", "a"])
  })

  test("ranks plain strings by fuzzy match", () => {
    const hits = matchItems(["settings", "session", "share"], "ses")
    expect(hits[0]).toBe("session")
    expect(hits).not.toContain("share")
  })

  test("matches objects on the given keys", () => {
    const items = [{ name: "alpha" }, { name: "beta" }]
    expect(matchItems(items, "bet", ["name"])).toEqual([{ name: "beta" }])
  })

  test("keeps source-matched results when filtering is disabled", () => {
    const items = [{ title: "Agenda" }]
    expect(matchItems(items, "a transcript match", false)).toEqual(items)
  })

  test("returns nothing for objects without filter keys", () => {
    expect(matchItems([{ name: "alpha" }], "al")).toEqual([])
  })
})

describe("toSections", () => {
  test("keeps first-seen heading order", () => {
    const groups = toSections(["b1", "a1", "b2"], { groupOf: (item) => item.charAt(0) })
    expect(groups.map((group) => group.heading)).toEqual(["b", "a"])
    expect(groups[0]?.entries).toEqual(["b1", "b2"])
  })

  test("sorts within groups without touching the input", () => {
    const input = ["c", "a", "b"]
    const groups = toSections(input, { order: (a, b) => a.localeCompare(b) })
    expect(groups[0]?.entries).toEqual(["a", "b", "c"])
    expect(input).toEqual(["c", "a", "b"])
  })

  test("orders sections with orderGroups", () => {
    const groups = toSections(["x1", "a1"], {
      groupOf: (item) => item.charAt(0),
      orderGroups: (a, b) => a.heading.localeCompare(b.heading),
    })
    expect(groups.map((group) => group.heading)).toEqual(["a", "x"])
  })
})

describe("scrollOffsetFor", () => {
  const viewport = { top: 0, height: 100, scrollTop: 0, scrollHeight: 500 }

  test("centres the target", () => {
    expect(scrollOffsetFor(viewport, { top: 200, height: 20 }, "center")).toBe(160)
  })

  test("leaves a visible target alone when nearest", () => {
    expect(scrollOffsetFor(viewport, { top: 10, height: 20 }, "nearest")).toBe(0)
  })

  test("scrolls just enough to reveal a target below", () => {
    expect(scrollOffsetFor(viewport, { top: 150, height: 20 }, "nearest")).toBe(70)
  })

  test("clamps to the scrollable range", () => {
    expect(scrollOffsetFor(viewport, { top: 490, height: 10 }, "center")).toBe(400)
    expect(scrollOffsetFor(viewport, { top: 0, height: 10 }, "center")).toBe(0)
  })
})

const chord = (key: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
})

describe("keyboard helpers", () => {
  test("isSubmitKey accepts Enter outside composition only", () => {
    expect(isSubmitKey({ key: "Enter", isComposing: false })).toBe(true)
    expect(isSubmitKey({ key: "Enter", isComposing: true })).toBe(false)
    expect(isSubmitKey({ key: "a", isComposing: false })).toBe(false)
  })

  test("chordArrow maps ctrl+n and ctrl+p to arrows", () => {
    expect(chordArrow(chord("n", { ctrlKey: true }))).toBe("ArrowDown")
    expect(chordArrow(chord("p", { ctrlKey: true }))).toBe("ArrowUp")
  })

  test("chordArrow ignores other modifiers and keys", () => {
    expect(chordArrow(chord("n"))).toBeUndefined()
    expect(chordArrow(chord("n", { ctrlKey: true, shiftKey: true }))).toBeUndefined()
    expect(chordArrow(chord("n", { ctrlKey: true, metaKey: true }))).toBeUndefined()
    expect(chordArrow(chord("x", { ctrlKey: true }))).toBeUndefined()
  })

  test("movesSelection covers arrows and chords", () => {
    expect(movesSelection(chord("ArrowDown"))).toBe(true)
    expect(movesSelection(chord("ArrowUp"))).toBe(true)
    expect(movesSelection(chord("p", { ctrlKey: true }))).toBe(true)
    expect(movesSelection(chord("a"))).toBe(false)
  })

  test("hasCommandModifier ignores shift", () => {
    expect(hasCommandModifier(chord("a", { shiftKey: true }))).toBe(false)
    expect(hasCommandModifier(chord("a", { altKey: true }))).toBe(true)
  })
})
