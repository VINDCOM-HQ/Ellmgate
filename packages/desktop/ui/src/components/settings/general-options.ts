import { DEFAULT_APP_FONT } from "@/context/preferences/defaults"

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

export const APP_FONTS = [
  { value: DEFAULT_APP_FONT, label: "appearance.font.default" },
  { value: "inter", label: "appearance.font.inter" },
  { value: "system", label: "appearance.font.system" },
  ...MONO_FONTS,
] as const

export function findBy<T, K>(items: readonly T[], pick: (item: T) => K, wanted: K) {
  return items.find((item) => pick(item) === wanted)
}
