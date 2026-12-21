import { THEMES } from "@ellmgate-ai/ui/theme/appearance"
import { test, expect } from "../../support/harness"
import { measureContrast, saveContrastReport, useTheme, type ContrastPair } from "../../pages/appearance"

const TEXT = 4.5
const GRAPHIC = 3

const PAIRS: readonly ContrastPair[] = [
  { text: "foreground", ground: "background", minimum: TEXT },
  { text: "foreground", ground: "card", minimum: TEXT },
  { text: "foreground", ground: "popover", minimum: TEXT },
  { text: "foreground", ground: "raised", minimum: TEXT },
  { text: "muted-foreground", ground: "background", minimum: TEXT },
  { text: "muted-foreground", ground: "card", minimum: TEXT },
  { text: "muted-foreground", ground: "popover", minimum: TEXT },
  { text: "primary-foreground", ground: "primary", minimum: TEXT },
  { text: "link", ground: "background", minimum: TEXT },
  { text: "link", ground: "card", minimum: TEXT },
  { text: "frame-foreground", ground: "frame", minimum: TEXT },
  { text: "frame-muted", ground: "frame", minimum: TEXT },
  { text: "foreground", ground: "frame-active", under: "frame", minimum: TEXT },
  { text: "foreground", ground: "warning-soft", under: "card", minimum: TEXT },
  { text: "foreground", ground: "destructive-soft", under: "card", minimum: TEXT },
  { text: "foreground", ground: "info-soft", under: "card", minimum: TEXT },
  { text: "foreground", ground: "success-soft", under: "card", minimum: TEXT },
  { text: "badge-success-text", ground: "success-soft", under: "card", minimum: TEXT },
  { text: "badge-warning-text", ground: "warning-soft", under: "card", minimum: TEXT },
  { text: "badge-danger-text", ground: "destructive-soft", under: "card", minimum: TEXT },
  { text: "badge-info-text", ground: "info-soft", under: "card", minimum: TEXT },
  { text: "primary-strong", ground: "background", minimum: TEXT },
  { text: "primary-strong", ground: "card", minimum: TEXT },
  { text: "primary-strong", ground: "popover", minimum: GRAPHIC },
  { text: "ring", ground: "popover", minimum: GRAPHIC },
  { text: "ring", ground: "background", minimum: GRAPHIC },
  { text: "light-trace", ground: "frame", minimum: GRAPHIC },
  { text: "frame-accent", ground: "frame", minimum: GRAPHIC },
  { text: "frame-accent", ground: "frame-active", under: "frame", minimum: GRAPHIC },
]

test.describe("theme contrast", () => {
  test("every theme keeps text at 4.5:1 and icons and controls at 3:1", async ({ page }) => {
    const results = []
    for (const theme of THEMES) {
      await useTheme(page, theme)
      await page.goto("/")
      await expect(page.locator("html")).toHaveAttribute("data-palette", theme.replace(/-(dark|light)$/, ""))
      results.push(...(await measureContrast(page, theme, PAIRS)))
    }
    await saveContrastReport(results, "contrast.json")
    const failing = results
      .filter((result) => result.ratio < result.minimum)
      .map((result) => `${result.theme}: --${result.text} on --${result.ground} is ${result.ratio}:1`)
    expect(failing).toEqual([])
  })
})
