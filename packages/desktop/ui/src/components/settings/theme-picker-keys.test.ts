import { describe, expect, test } from "bun:test"
import { THEME_CHOICES } from "@ellmgate-ai/ui/theme"
import { nextChoice } from "./theme-picker-keys"

describe("nextChoice", () => {
  test("moves forward with the right and down arrows and wraps at the end", () => {
    expect(nextChoice(THEME_CHOICES, "system", "ArrowRight")).toBe("dusk-dark")
    expect(nextChoice(THEME_CHOICES, "system", "ArrowDown")).toBe("dusk-dark")
    expect(nextChoice(THEME_CHOICES, "contrast-light", "ArrowRight")).toBe("system")
  })

  test("moves back with the left and up arrows and wraps at the start", () => {
    expect(nextChoice(THEME_CHOICES, "dusk-dark", "ArrowLeft")).toBe("system")
    expect(nextChoice(THEME_CHOICES, "system", "ArrowUp")).toBe("contrast-light")
  })

  test("jumps to the first and last choice with Home and End", () => {
    expect(nextChoice(THEME_CHOICES, "aqua-dark", "Home")).toBe("system")
    expect(nextChoice(THEME_CHOICES, "aqua-dark", "End")).toBe("contrast-light")
  })

  test("ignores other keys and empty lists", () => {
    expect(nextChoice(THEME_CHOICES, "aqua-dark", "Enter")).toBeUndefined()
    expect(nextChoice([], "aqua-dark", "ArrowRight")).toBeUndefined()
  })
})
