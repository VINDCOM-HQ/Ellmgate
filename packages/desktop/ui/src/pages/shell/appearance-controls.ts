import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import {
  THEME_CHOICES,
  themeParts,
  type useTheme,
  type Mode,
  type Palette,
  type ThemeChoice,
} from "@ellmgate-ai/ui/theme"
import type { useLocale, Locale } from "@/context/locale/locale"

const MODE_KEYS = {
  light: "appearance.schemes.light",
  dark: "appearance.schemes.dark",
} as const satisfies Record<Mode, string>

const PALETTE_KEYS = {
  dusk: "appearance.accent.dusk",
  aqua: "appearance.accent.aqua",
  amber: "appearance.accent.amber",
  indigo: "appearance.accent.indigo",
  rose: "appearance.accent.rose",
  contrast: "appearance.accent.contrast",
} as const satisfies Record<Palette, string>

type LabelKey =
  | (typeof MODE_KEYS)[Mode]
  | (typeof PALETTE_KEYS)[Palette]
  | "appearance.schemes.system"
  | "appearance.theme.name"

type Translate = (key: LabelKey, params?: { palette: string; mode: string }) => string

export function paletteLabel(t: Translate, palette: Palette) {
  return t(PALETTE_KEYS[palette])
}

export function modeLabel(t: Translate, mode: Mode) {
  return t(MODE_KEYS[mode])
}

export function themeLabel(t: Translate, choice: ThemeChoice) {
  if (choice === "system") return t("appearance.schemes.system")
  const { palette, mode } = themeParts(choice)
  return t("appearance.theme.name", { palette: paletteLabel(t, palette), mode: modeLabel(t, mode) })
}

export function cycleStep<T>(options: readonly T[], current: T, direction: number): T | undefined {
  if (options.length === 0) return undefined
  const at = options.indexOf(current)
  if (at === -1) return options[0]
  const size = options.length
  return options[(((at + direction) % size) + size) % size]
}

export function createAppearanceControls(deps: {
  theme: ReturnType<typeof useTheme>
  i18n: ReturnType<typeof useLocale>
}) {
  const { theme, i18n } = deps
  const label = (choice: ThemeChoice) => themeLabel(i18n.t, choice)
  const announce = (title: string, description: string) => showToast({ title, description })

  const cycleTheme = (direction = 1) => {
    const next = cycleStep(THEME_CHOICES, theme.choice(), direction)
    if (!next) return
    theme.setTheme(next)
    announce(i18n.t("appearance.toast.accent"), label(next))
  }

  const toggleMode = () => announce(i18n.t("appearance.toast.accent"), label(theme.toggleMode()))

  const setLocale = (next: Locale) => {
    if (next === i18n.locale()) return
    i18n.setLocale(next)
    announce(
      i18n.t("appearance.toast.language"),
      i18n.t("appearance.toast.languageNow", { language: i18n.label(next) }),
    )
  }

  const cycleLanguage = (direction = 1) => {
    const next = cycleStep(i18n.locales, i18n.locale(), direction)
    if (next) setLocale(next)
  }

  return {
    choices: THEME_CHOICES,
    themeLabel: label,
    cycleTheme,
    toggleMode,
    setLocale,
    cycleLanguage,
  }
}
