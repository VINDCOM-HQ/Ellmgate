import type { ToneID } from "@/utils/chime-tones"

export interface AlertToggles {
  agent: boolean
  permissions: boolean
  errors: boolean
}

export interface ChimeTones {
  agent: ToneID
  permissions: ToneID
  errors: ToneID
}

export interface Preferences {
  general: { autoSave: boolean }
  desktop: { alwaysOnTop: boolean }
  appearance: { fontSize: number; font: string; appFont: string }
  keybinds: Record<string, string>
  notifications: AlertToggles
  sounds: ChimeTones
}

export const DEFAULT_APP_FONT = "default"
export const DEFAULT_FONT = "ibm-plex-mono"

export const DEFAULT_PREFERENCES: Preferences = {
  general: { autoSave: true },
  desktop: { alwaysOnTop: false },
  appearance: { fontSize: 14, font: DEFAULT_FONT, appFont: DEFAULT_APP_FONT },
  keybinds: {},
  notifications: { agent: true, permissions: true, errors: false },
  sounds: { agent: "chime", permissions: "pluck", errors: "drop" },
}

const BASE_STACK = [
  "IBM Plex Mono",
  "IBM Plex Mono Fallback",
  "ui-monospace",
  "SFMono-Regular",
  "Menlo",
  "Monaco",
  "Consolas",
  "Liberation Mono",
  "Courier New",
  "monospace",
]

const GENERIC_FAMILIES = new Set(["ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", "monospace"])

const PREFERRED_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  [DEFAULT_FONT]: [],
  "cascadia-code": ["Cascadia Code", "Cascadia Code NF", "Cascadia Mono"],
  "fira-code": ["Fira Code", "Fira Code Nerd Font", "FiraCode Nerd Font"],
  hack: ["Hack", "Hack Nerd Font", "Hack Nerd Font Mono"],
  inconsolata: ["Inconsolata", "Inconsolata Nerd Font"],
  "intel-one-mono": ["Intel One Mono", "IntoneMono Nerd Font"],
  iosevka: ["Iosevka", "Iosevka Nerd Font"],
  "jetbrains-mono": ["JetBrains Mono", "JetBrainsMono Nerd Font", "JetBrainsMono Nerd Font Mono"],
  "meslo-lgs": ["MesloLGS NF", "Meslo LG S", "MesloLGS Nerd Font"],
  "roboto-mono": ["Roboto Mono", "RobotoMono Nerd Font"],
  "source-code-pro": ["Source Code Pro", "SauceCodePro Nerd Font"],
  "ubuntu-mono": ["Ubuntu Mono", "UbuntuMono Nerd Font"],
}

const cssFamily = (name: string) => (GENERIC_FAMILIES.has(name) ? name : `"${name}"`)

export function monoFontFamily(font: string | undefined) {
  const preferred = font && Object.hasOwn(PREFERRED_FAMILIES, font) ? PREFERRED_FAMILIES[font]! : []
  return [...preferred, ...BASE_STACK].map(cssFamily).join(", ")
}

export function appFont(font: string | undefined) {
  if (font === "inter" || font === "system" || (font && Object.hasOwn(PREFERRED_FAMILIES, font))) return font
  return DEFAULT_APP_FONT
}

export function appFontFamily(font: string | undefined) {
  switch (appFont(font)) {
    case DEFAULT_APP_FONT:
      return "var(--type-sans)"
    case "inter":
      return "var(--ellmgate-font-sans)"
    case "system":
      return "system-ui, sans-serif"
    default:
      return monoFontFamily(font)
  }
}

export function fontVariables(font: string | undefined, legacyCodeFont: string | undefined) {
  if (appFont(font) === DEFAULT_APP_FONT) {
    return { "--type-sans": "", "--type-display": "", "--type-mono": monoFontFamily(legacyCodeFont) }
  }
  const family = appFontFamily(font)
  return { "--type-sans": family, "--type-display": family, "--type-mono": family }
}
