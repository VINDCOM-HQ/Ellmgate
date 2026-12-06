export type KeybindConfig = string

export interface Keybind {
  key: string
  ctrl: boolean
  meta: boolean
  shift: boolean
  alt: boolean
}

type Modifier = "ctrl" | "meta" | "shift" | "alt"

export const IS_MAC = typeof navigator === "object" && /(Mac|iPod|iPhone|iPad)/.test(navigator.platform)

const MODIFIER_ALIASES: Readonly<Record<string, Modifier | "mod">> = {
  ctrl: "ctrl",
  control: "ctrl",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  alt: "alt",
  option: "alt",
  shift: "shift",
  mod: "mod",
}

const KEY_NAMES: Readonly<Record<string, string>> = { ",": "comma", "+": "plus", " ": "space" }

const KEY_GLYPHS: Readonly<Record<string, string>> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  comma: ",",
  plus: "+",
  space: "Space",
}

const MODIFIER_LABELS: ReadonlyArray<[Modifier, string, string]> = [
  ["ctrl", "⌃", "Ctrl"],
  ["alt", "⌥", "Alt"],
  ["shift", "⇧", "Shift"],
  ["meta", "⌘", "Meta"],
]

const isDisabled = (config: string | undefined) => !config || config === "none"

export function eventKeyName(key: string) {
  return KEY_NAMES[key] ?? key.toLowerCase()
}

export function chordSignature(chord: Keybind) {
  const flags = [chord.ctrl, chord.meta, chord.shift, chord.alt].map((on) => (on ? "1" : "0")).join("")
  return `${chord.key}|${flags}`
}

export function eventSignature(event: KeyboardEvent) {
  return chordSignature({
    key: eventKeyName(event.key),
    ctrl: !!event.ctrlKey,
    meta: !!event.metaKey,
    shift: !!event.shiftKey,
    alt: !!event.altKey,
  })
}

function parseChord(text: string, mac: boolean): Keybind {
  return text
    .trim()
    .toLowerCase()
    .split("+")
    .reduce<Keybind>(
      (chord, token) => {
        const alias = MODIFIER_ALIASES[token]
        if (!alias) return { ...chord, key: token }
        const modifier = alias === "mod" ? (mac ? "meta" : "ctrl") : alias
        return { ...chord, [modifier]: true }
      },
      { key: "", ctrl: false, meta: false, shift: false, alt: false },
    )
}

export function parseKeybind(config: string, mac = IS_MAC): Keybind[] {
  if (isDisabled(config)) return []
  return config.split(",").map((chord) => parseChord(chord, mac))
}

export function matchKeybind(keybinds: Keybind[], event: KeyboardEvent): boolean {
  const signature = eventSignature(event)
  return keybinds.some((chord) => chordSignature(chord) === signature)
}

function keyLabel(key: string) {
  const lower = key.toLowerCase()
  const glyph = KEY_GLYPHS[lower]
  if (glyph) return glyph
  if (lower.length === 1) return lower.toUpperCase()
  return lower[0]!.toUpperCase() + lower.slice(1)
}

export function formatKeybind(config: string, mac = IS_MAC): string {
  const [first] = parseKeybind(config, mac)
  if (!first) return ""
  const modifiers = MODIFIER_LABELS.filter(([flag]) => first[flag]).map(([, glyph, word]) => (mac ? glyph : word))
  const labels = first.key ? [...modifiers, keyLabel(first.key)] : modifiers
  return labels.join(mac ? "" : "+")
}
