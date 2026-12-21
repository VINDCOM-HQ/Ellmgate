export const PALETTES = ["dusk", "aqua", "amber", "indigo", "rose", "contrast"] as const
export const MODES = ["dark", "light"] as const
export const SYSTEM_THEME = "system"

export type Palette = (typeof PALETTES)[number]
export type Mode = (typeof MODES)[number]
export type ThemeId = `${Palette}-${Mode}`
export type LightTheme = `${Palette}-light`
export type DarkTheme = `${Palette}-dark`
export type ThemeChoice = ThemeId | typeof SYSTEM_THEME

export type Appearance = {
  readonly theme: ThemeChoice
  readonly light: LightTheme
  readonly dark: DarkTheme
}

export function themeId<P extends Palette, M extends Mode>(palette: P, mode: M): `${P}-${M}` {
  return `${palette}-${mode}`
}

export const THEMES: readonly ThemeId[] = MODES.flatMap((mode) => PALETTES.map((palette) => themeId(palette, mode)))
export const THEME_CHOICES: readonly ThemeChoice[] = [SYSTEM_THEME, ...THEMES]

export const DEFAULT_APPEARANCE: Appearance = { theme: SYSTEM_THEME, light: "dusk-light", dark: "dusk-dark" }
export const APPEARANCE_STORAGE_KEY = "ellmgate-appearance"

const LEGACY_SCHEMES = ["system", "light", "dark"] as const
type LegacyScheme = (typeof LEGACY_SCHEMES)[number]

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function isPalette(value: unknown): value is Palette {
  return typeof value === "string" && (PALETTES as readonly string[]).includes(value)
}

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value)
}

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === SYSTEM_THEME || isThemeId(value)
}

export function themeParts(theme: ThemeId): { readonly palette: Palette; readonly mode: Mode } {
  const cut = theme.lastIndexOf("-")
  const palette = theme.slice(0, cut)
  return {
    palette: isPalette(palette) ? palette : "dusk",
    mode: theme.slice(cut + 1) === "light" ? "light" : "dark",
  }
}

export function counterpart(theme: ThemeId): ThemeId {
  const { palette, mode } = themeParts(theme)
  return themeId(palette, mode === "dark" ? "light" : "dark")
}

function isLightTheme(value: unknown): value is LightTheme {
  return isThemeId(value) && themeParts(value).mode === "light"
}

function isDarkTheme(value: unknown): value is DarkTheme {
  return isThemeId(value) && themeParts(value).mode === "dark"
}

export function chooseTheme(appearance: Appearance, choice: ThemeChoice): Appearance {
  if (choice === SYSTEM_THEME) return { ...appearance, theme: SYSTEM_THEME }
  return {
    theme: choice,
    light: isLightTheme(choice) ? choice : appearance.light,
    dark: isDarkTheme(choice) ? choice : appearance.dark,
  }
}

function isLegacyScheme(value: unknown): value is LegacyScheme {
  return typeof value === "string" && (LEGACY_SCHEMES as readonly string[]).includes(value)
}

export function migrateLegacyAppearance(scheme: unknown, palette: unknown): Appearance {
  const family = isPalette(palette) ? palette : "dusk"
  const legacy = isLegacyScheme(scheme) ? scheme : SYSTEM_THEME
  return {
    theme: legacy === SYSTEM_THEME ? SYSTEM_THEME : themeId(family, legacy),
    light: themeId(family, "light"),
    dark: themeId(family, "dark"),
  }
}

function fromRecord(record: Record<string, unknown>): Appearance {
  if (!("theme" in record)) return migrateLegacyAppearance(record.scheme, record.palette)
  const slots: Appearance = {
    theme: DEFAULT_APPEARANCE.theme,
    light: isLightTheme(record.light) ? record.light : DEFAULT_APPEARANCE.light,
    dark: isDarkTheme(record.dark) ? record.dark : DEFAULT_APPEARANCE.dark,
  }
  return isThemeChoice(record.theme) ? chooseTheme(slots, record.theme) : slots
}

function storedRecord(raw: string | null): Record<string, unknown> | undefined {
  if (raw === null) return undefined
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
    return value as Record<string, unknown>
  } catch {
    return undefined
  }
}

export function isLegacyAppearance(raw: string | null): boolean {
  const record = storedRecord(raw)
  return record !== undefined && !("theme" in record)
}

export function parseAppearance(raw: string | null): Appearance | undefined {
  const record = storedRecord(raw)
  return record && fromRecord(record)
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

export function upgradeStoredAppearance(store: KeyValueStore | undefined): void {
  if (!store) return
  try {
    const raw = store.getItem(APPEARANCE_STORAGE_KEY)
    if (isLegacyAppearance(raw)) writeAppearance(store, parseAppearance(raw) ?? DEFAULT_APPEARANCE)
  } catch {
    return
  }
}

export function resolveTheme(appearance: Appearance, systemPrefersDark: boolean): ThemeId {
  if (appearance.theme !== SYSTEM_THEME) return appearance.theme
  return systemPrefersDark ? appearance.dark : appearance.light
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

export function applyTheme(root: AppearanceTarget, theme: ThemeId): void {
  const { mode, palette } = themeParts(theme)
  applyAppearance(root, mode, palette)
}
