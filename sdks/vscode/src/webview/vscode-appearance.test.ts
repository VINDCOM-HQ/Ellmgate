import { describe, expect, test } from "bun:test"
import { vscodeAppearance } from "./vscode-appearance"

describe("vscodeAppearance", () => {
  test("follows the VS Code colour theme kind", () => {
    expect(vscodeAppearance(["vscode-light"])).toEqual({ mode: "light", palette: "dusk" })
    expect(vscodeAppearance(["vscode-dark"])).toEqual({ mode: "dark", palette: "dusk" })
  })

  test("uses the contrast palette for high contrast themes", () => {
    expect(vscodeAppearance(["vscode-high-contrast"])).toEqual({ mode: "dark", palette: "contrast" })
    expect(vscodeAppearance(["vscode-high-contrast", "vscode-high-contrast-light"])).toEqual({
      mode: "light",
      palette: "contrast",
    })
  })

  test("goes dark while signing in, keeping the palette", () => {
    expect(vscodeAppearance(["vscode-light"], true)).toEqual({ mode: "dark", palette: "dusk" })
    expect(vscodeAppearance(["vscode-high-contrast", "vscode-high-contrast-light"], true)).toEqual({
      mode: "dark",
      palette: "contrast",
    })
  })

  test("defaults to light when VS Code sets no theme class", () => {
    expect(vscodeAppearance([])).toEqual({ mode: "light", palette: "dusk" })
  })
})
