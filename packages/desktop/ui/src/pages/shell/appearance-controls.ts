import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import type { useTheme, ColorScheme, Palette } from "@ellmgate-ai/ui/theme"
import type { useLocale, Locale } from "@/context/locale/locale"

export const COLOR_SCHEME_ORDER: readonly ColorScheme[] = ["system", "light", "dark"]

const SCHEME_KEYS = {
  system: "appearance.schemes.system",
  light: "appearance.schemes.light",
  dark: "appearance.schemes.dark",
} as const satisfies Record<ColorScheme, string>

const PALETTE_KEYS = {
  dusk: "appearance.accent.dusk",
  aqua: "appearance.accent.aqua",
  amber: "appearance.accent.amber",
  contrast: "appearance.accent.contrast",
} as const satisfies Record<Palette, string>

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
  const paletteLabel = (palette: Palette) => i18n.t(PALETTE_KEYS[palette])
  const schemeLabel = (scheme: ColorScheme) => i18n.t(SCHEME_KEYS[scheme])
  const announce = (title: string, description: string) => showToast({ title, description })

  const cycleTheme = (direction = 1) => {
    const next = cycleStep(theme.palettes, theme.palette(), direction)
    if (!next) return
    theme.setPalette(next)
    announce(i18n.t("appearance.toast.accent"), paletteLabel(next))
  }

  const cycleColorScheme = (direction = 1) => {
    const next = cycleStep(COLOR_SCHEME_ORDER, theme.colorScheme(), direction)
    if (!next) return
    theme.setColorScheme(next)
    announce(i18n.t("appearance.toast.scheme"), schemeLabel(next))
  }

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
    schemeOrder: COLOR_SCHEME_ORDER,
    paletteLabel,
    schemeLabel,
    cycleTheme,
    cycleColorScheme,
    setLocale,
    cycleLanguage,
  }
}
