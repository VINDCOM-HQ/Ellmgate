export const COLOR_SCHEMES = ["system", "light", "dark"] as const
export const PALETTES = ["dusk", "aqua", "amber", "contrast"] as const

export type ColorScheme = (typeof COLOR_SCHEMES)[number]
export type Palette = (typeof PALETTES)[number]
export type Mode = "light" | "dark"

export type Appearance = {
  readonly scheme: ColorScheme
  readonly palette: Palette
}

export const DEFAULT_APPEARANCE: Appearance = { scheme: "system", palette: "dusk" }
export const APPEARANCE_STORAGE_KEY = "ellmgate-appearance"

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function isColorScheme(value: unknown): value is ColorScheme {
  return typeof value === "string" && (COLOR_SCHEMES as readonly string[]).includes(value)
}

export function isPalette(value: unknown): value is Palette {
  return typeof value === "string" && (PALETTES as readonly string[]).includes(value)
}

export function parseAppearance(raw: string | null): Appearance | undefined {
  if (raw === null) return undefined
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== "object" || value === null) return undefined
    const record = value as Record<string, unknown>
    return {
      scheme: isColorScheme(record.scheme) ? record.scheme : DEFAULT_APPEARANCE.scheme,
      palette: isPalette(record.palette) ? record.palette : DEFAULT_APPEARANCE.palette,
    }
  } catch {
    return undefined
  }
}

export function readAppearance(store: KeyValueStore | undefined): Appearance {
  if (!store) return DEFAULT_APPEARANCE
  try {
    return parseAppearance(store.getItem(APPEARANCE_STORAGE_KEY)) ?? DEFAULT_APPEARANCE
  } catch {
    return DEFAULT_APPEARANCE
  }
}

export function writeAppearance(store: KeyValueStore | undefined, appearance: Appearance): void {
  if (!store) return
  try {
    store.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance))
  } catch {
    return
  }
}

export function resolveMode(scheme: ColorScheme, systemPrefersDark: boolean): Mode {
  if (scheme === "system") return systemPrefersDark ? "dark" : "light"
  return scheme
}

export type AppearanceTarget = {
  readonly classList: Pick<DOMTokenList, "toggle">
  readonly dataset: DOMStringMap
  readonly style: { colorScheme: string }
}

export function applyAppearance(root: AppearanceTarget, mode: Mode, palette: Palette): void {
  root.classList.toggle("dark", mode === "dark")
  root.dataset.theme = mode
  root.dataset.colorScheme = mode
  root.dataset.palette = palette
  root.style.colorScheme = mode
}
