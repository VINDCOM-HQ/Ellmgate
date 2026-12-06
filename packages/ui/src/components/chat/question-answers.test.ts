import { describe, expect, test } from "bun:test"
import { choose, commitDraft, draft, emptySheet, finalAnswers, goTo, toggle } from "./question-answers"

describe("answer sheet", () => {
  test("choosing records the answer and moves on", () => {
    const sheet = choose(emptySheet, "Yes")
    expect(sheet.answers[0]).toEqual(["Yes"])
    expect(sheet.step).toBe(1)
  })

  test("toggling adds and removes labels without touching the original", () => {
    const once = toggle(emptySheet, "A")
    const twice = toggle(toggle(once, "B"), "A")
    expect(once.answers[0]).toEqual(["A"])
    expect(twice.answers[0]).toEqual(["B"])
    expect(emptySheet.answers).toEqual([])
  })

  test("a blank draft just closes the editor", () => {
    const sheet = commitDraft({ ...draft(emptySheet, "   "), editing: true }, false)
    expect(sheet.editing).toBe(false)
    expect(sheet.answers).toEqual([])
  })

  test("a single-choice draft becomes the answer and advances", () => {
    const sheet = commitDraft({ ...draft(emptySheet, " custom "), editing: true }, false)
    expect(sheet.answers[0]).toEqual(["custom"])
    expect(sheet.drafts[0]).toBe("custom")
    expect(sheet.step).toBe(1)
  })

  test("a multi-choice draft is appended once", () => {
    const base = toggle(emptySheet, "A")
    const sheet = commitDraft(commitDraft(draft(base, "B"), true), true)
    expect(sheet.answers[0]).toEqual(["A", "B"])
    expect(sheet.step).toBe(0)
  })

  test("final answers fill gaps with empty lists", () => {
    const sheet = choose(goTo(emptySheet, 1), "Later")
    expect(finalAnswers(sheet, 3)).toEqual([[], ["Later"], []])
  })
})
