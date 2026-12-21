import type { Page } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import { STORAGE_KEYS, seedBeforeLoad } from "../support/browser-storage"
import { contrastRatio, over, parseColour, type Rgba } from "../support/contrast"

export const THEME_SCREEN_FOLDER = "e2e/test-results/theme-screens"

export type ContrastPair = {
  readonly text: string
  readonly ground: string
  readonly under?: string
  readonly minimum: number
}

export type ContrastResult = ContrastPair & { readonly theme: string; readonly ratio: number }

export async function useTheme(page: Page, theme: string): Promise<void> {
  const mode = theme.endsWith("-light") ? "light" : "dark"
  const slots = mode === "light" ? { light: theme, dark: "dusk-dark" } : { light: "dusk-light", dark: theme }
  await seedBeforeLoad(page, STORAGE_KEYS.appearance, { theme, ...slots })
}

export async function captureThemeScreen(page: Page, theme: string, view: string): Promise<void> {
  await page.screenshot({
    path: `${THEME_SCREEN_FOLDER}/${theme}-${view}.png`,
    animations: "disabled",
    caret: "hide",
  })
}

export async function resolvedTokens(page: Page, names: readonly string[]): Promise<Record<string, string>> {
  return page.evaluate((tokens) => {
    const probe = document.createElement("span")
    document.body.append(probe)
    const resolved = Object.fromEntries(
      tokens.map((name) => {
        probe.style.color = `var(--${name})`
        return [name, getComputedStyle(probe).color]
      }),
    )
    probe.remove()
    return resolved
  }, names)
}

function solid(colour: Rgba | undefined, name: string): Rgba {
  if (!colour) throw new Error(`--${name} did not resolve to a colour`)
  return colour
}

export async function measureContrast(
  page: Page,
  theme: string,
  pairs: readonly ContrastPair[],
): Promise<readonly ContrastResult[]> {
  const names = [...new Set(pairs.flatMap((pair) => [pair.text, pair.ground, pair.under ?? pair.ground]))]
  const tokens = await resolvedTokens(page, names)
  const colour = (name: string) => solid(parseColour(tokens[name] ?? ""), name)
  return pairs.map((pair) => {
    const base = colour(pair.under ?? pair.ground)
    const ground = pair.under ? over(colour(pair.ground), base) : base
    const text = over(colour(pair.text), ground)
    return { ...pair, theme, ratio: Math.round(contrastRatio(text, ground) * 100) / 100 }
  })
}

export async function saveContrastReport(results: readonly ContrastResult[], file: string): Promise<void> {
  await mkdir(THEME_SCREEN_FOLDER, { recursive: true })
  await writeFile(`${THEME_SCREEN_FOLDER}/${file}`, JSON.stringify(results, null, 2))
}
