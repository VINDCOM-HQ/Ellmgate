import { describe, expect, test } from "bun:test"
import { THEME_CHOICES } from "@ellmgate-ai/ui/theme"
import { cycleStep, themeLabel } from "./appearance-controls"

describe("cycleStep", () => {
  test("moves forward and backward with wrap-around", () => {
    expect(cycleStep(["a", "b", "c"], "c", 1)).toBe("a")
    expect(cycleStep(["a", "b", "c"], "a", -1)).toBe("c")
    expect(cycleStep(["a", "b", "c"], "a", 1)).toBe("b")
  })

  test("falls back to the first option for an unknown value", () => {
    expect(cycleStep(["a", "b"], "z", 1)).toBe("a")
  })

  test("returns nothing for an empty list", () => {
    expect(cycleStep([], "a", 1)).toBeUndefined()
  })

  test("cycles every theme and wraps back to following the system", () => {
    expect(cycleStep(THEME_CHOICES, "system", 1)).toBe("dusk-dark")
    expect(cycleStep(THEME_CHOICES, "contrast-light", 1)).toBe("system")
  })
})

describe("themeLabel", () => {
  const t = (key: string, params?: { palette: string; mode: string }) =>
    key === "appearance.theme.name" ? `${params?.palette} / ${params?.mode}` : key

  test("names a theme by its palette and mode", () => {
    expect(themeLabel(t, "aqua-light")).toBe("appearance.accent.aqua / appearance.schemes.light")
    expect(themeLabel(t, "contrast-dark")).toBe("appearance.accent.contrast / appearance.schemes.dark")
  })

  test("names following the system as the system choice", () => {
    expect(themeLabel(t, "system")).toBe("appearance.schemes.system")
  })
})
