import { describe, expect, test } from "bun:test"
import { DEFAULT_PREFERENCES, fontVariables, monoFontFamily } from "./defaults"

describe("fontVariables", () => {
  test("applies the chosen font to code only, so the interface keeps the brand sans", () => {
    expect(fontVariables("jetbrains-mono")).toEqual({ "--type-mono": monoFontFamily("jetbrains-mono") })
    expect(Object.keys(fontVariables(undefined))).toEqual(["--type-mono"])
  })
})

describe("monoFontFamily", () => {
  test("uses the default stack when unset or unknown", () => {
    const fallback = monoFontFamily(undefined)
    expect(fallback.startsWith('"IBM Plex Mono", "IBM Plex Mono Fallback", ui-monospace')).toBe(true)
    expect(fallback.endsWith('"Liberation Mono", "Courier New", monospace')).toBe(true)
    expect(monoFontFamily("nope")).toBe(fallback)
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
