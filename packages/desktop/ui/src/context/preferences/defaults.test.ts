import { describe, expect, test } from "bun:test"
import { DEFAULT_PREFERENCES, appFontFamily, fontVariables, monoFontFamily } from "./defaults"

describe("fontVariables", () => {
  test("preserves an existing code font with default app typography", () => {
    expect(fontVariables("default", "jetbrains-mono")).toEqual({
      "--type-sans": "",
      "--type-display": "",
      "--type-mono": monoFontFamily("jetbrains-mono"),
    })
    expect(fontVariables(undefined, undefined)).toEqual(fontVariables("unknown", undefined))
  })

  test("applies the selected app font to every typography role", () => {
    for (const id of ["inter", "system", "jetbrains-mono"]) {
      const family = appFontFamily(id)
      expect(fontVariables(id, "fira-code")).toEqual({
        "--type-sans": family,
        "--type-display": family,
        "--type-mono": family,
      })
    }
  })
})

describe("monoFontFamily", () => {
  test("uses the default stack when unset or unknown", () => {
    const fallback = monoFontFamily(undefined)
    expect(fallback.startsWith('"IBM Plex Mono", "IBM Plex Mono Fallback", ui-monospace')).toBe(true)
    expect(fallback.endsWith('"Liberation Mono", "Courier New", monospace')).toBe(true)
    expect(monoFontFamily("nope")).toBe(fallback)
    expect(monoFontFamily("constructor")).toBe(fallback)
  })

  test("puts the bundled face of the chosen font first, then local installs", () => {
    expect(monoFontFamily("jetbrains-mono").startsWith('"JetBrains Mono", "JetBrainsMono Nerd Font"')).toBe(true)
    expect(monoFontFamily("hack").startsWith('"Hack", "Hack Nerd Font", "Hack Nerd Font Mono", "IBM Plex Mono"')).toBe(
      true,
    )
  })
})

describe("DEFAULT_SETTINGS", () => {
  test("enables agent notifications but not error notifications", () => {
    expect(DEFAULT_PREFERENCES.notifications).toEqual({ agent: true, permissions: true, errors: false })
    expect(DEFAULT_PREFERENCES.appearance.font).toBe("ibm-plex-mono")
  })
})
