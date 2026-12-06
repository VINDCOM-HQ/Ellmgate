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
  general: { autoSave: boolean; releaseNotes: boolean }
  updates: { startup: boolean }
  desktop: { alwaysOnTop: boolean }
  appearance: { fontSize: number; font: string }
  keybinds: Record<string, string>
  notifications: AlertToggles
  sounds: ChimeTones
}

export const DEFAULT_FONT = "ibm-plex-mono"

export const DEFAULT_PREFERENCES: Preferences = {
  general: { autoSave: true, releaseNotes: true },
  updates: { startup: true },
  desktop: { alwaysOnTop: false },
  appearance: { fontSize: 14, font: DEFAULT_FONT },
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
  const preferred = PREFERRED_FAMILIES[font ?? DEFAULT_FONT] ?? PREFERRED_FAMILIES[DEFAULT_FONT]!
  return [...preferred, ...BASE_STACK].map(cssFamily).join(", ")
}

export function fontVariables(font: string | undefined): Readonly<Record<"--type-mono", string>> {
  return { "--type-mono": monoFontFamily(font) }
}
