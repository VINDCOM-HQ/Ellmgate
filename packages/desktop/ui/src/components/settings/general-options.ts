import type { ColorScheme } from "@ellmgate-ai/ui/theme"

const FONT_SLUGS = [
  ["ibm-plex-mono", "ibmPlexMono"],
  ["cascadia-code", "cascadiaCode"],
  ["fira-code", "firaCode"],
  ["hack", "hack"],
  ["inconsolata", "inconsolata"],
  ["intel-one-mono", "intelOneMono"],
  ["iosevka", "iosevka"],
  ["jetbrains-mono", "jetbrainsMono"],
  ["meslo-lgs", "mesloLgs"],
  ["roboto-mono", "robotoMono"],
  ["source-code-pro", "sourceCodePro"],
  ["ubuntu-mono", "ubuntuMono"],
] as const

type FontSlug = (typeof FONT_SLUGS)[number]

export const MONO_FONTS = FONT_SLUGS.map(([value, name]) => ({
  value,
  label: `appearance.font.${name}` as `appearance.font.${FontSlug[1]}`,
}))

export type MonoFont = (typeof MONO_FONTS)[number]

export const COLOR_SCHEMES = ["system", "light", "dark"] as const satisfies readonly ColorScheme[]

export const colorSchemeLabelKey = (scheme: ColorScheme) => `appearance.schemes.${scheme}` as const

export const FONT_SAMPLE = "const answer = fibonacci(42) // 267914296"

export function findBy<T, K>(items: readonly T[], pick: (item: T) => K, wanted: K) {
  return items.find((item) => pick(item) === wanted)
}
