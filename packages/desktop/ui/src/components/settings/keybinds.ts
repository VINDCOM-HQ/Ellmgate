import fuzzysort from "fuzzysort"
import type { Keybind } from "@/context/actions/actions"
import { DEFAULT_KEYBINDS } from "@/context/actions/default-keybinds"
import { isFeatured } from "@/context/actions/registry"

export const PALETTE_COMMAND = "palette:show"
export const PALETTE_FALLBACK_KEYBIND = DEFAULT_KEYBINDS[PALETTE_COMMAND]

export type KeybindSection = "general" | "session" | "navigation" | "modelAndAgent" | "prompt"

export const KEYBIND_SECTIONS: readonly KeybindSection[] = [
  "general",
  "session",
  "navigation",
  "modelAndAgent",
  "prompt",
]

export type KeybindSectionKey = `preferences.keys.section.${KeybindSection}`

export const sectionLabelKey = (section: KeybindSection): KeybindSectionKey => `preferences.keys.section.${section}`

const PREFIX_SECTIONS: ReadonlyArray<readonly [KeybindSection, readonly string[]]> = [
  ["modelAndAgent", ["model:", "agent:", "tools:"]],
  ["navigation", ["files:"]],
  ["prompt", ["prompt:"]],
  ["session", ["chat:", "timeline:", "approvals:"]],
]

export function sectionOf(id: string): KeybindSection {
  if (id === PALETTE_COMMAND) return "general"
  const hit = PREFIX_SECTIONS.find(([, prefixes]) => prefixes.some((prefix) => id.startsWith(prefix)))
  return hit ? hit[0] : "general"
}

export type KeybindEntry = { id: string; title: string; section: KeybindSection }

type Titled = { id: string; title: string }

export function collectEntries(input: {
  paletteTitle: string
  sources: ReadonlyArray<ReadonlyArray<Titled>>
  overrides: Readonly<Record<string, unknown>> | undefined
}): KeybindEntry[] {
  const titles = new Map<string, string>([[PALETTE_COMMAND, input.paletteTitle]])
  const registered = input.sources.flat().filter((item) => !isFeatured(item.id))
  registered.forEach((item) => titles.set(item.id, item.title))
  Object.entries(input.overrides ?? {})
    .filter(([id, value]) => typeof value === "string" && !titles.has(id))
    .forEach(([id]) => titles.set(id, id))
  return [...titles].map(([id, title]) => ({ id, title, section: sectionOf(id) }))
}

export type SectionedIds = ReadonlyArray<{ section: KeybindSection; ids: string[] }>

function bucket(entries: readonly KeybindEntry[]): SectionedIds {
  return KEYBIND_SECTIONS.map((section) => ({
    section,
    ids: entries.filter((entry) => entry.section === section).map((entry) => entry.id),
  }))
}

export function sectionEntries(entries: readonly KeybindEntry[]): SectionedIds {
  const sorted = entries.toSorted((left, right) => left.title.localeCompare(right.title))
  return bucket(sorted)
}

export function searchEntries(
  entries: readonly KeybindEntry[],
  query: string,
  keybindOf: (id: string) => string,
): SectionedIds {
  const needle = query.trim().toLowerCase()
  if (!needle) return sectionEntries(entries)
  const haystack = entries.map((entry) => ({ ...entry, keybind: keybindOf(entry.id) }))
  const ranked = fuzzysort.go(needle, haystack, { keys: ["title", "keybind"], threshold: -10000 })
  return bucket(ranked.map((hit) => hit.obj))
}

export const hasAnyIds = (sections: SectionedIds) => sections.some((group) => group.ids.length > 0)

export const nonEmptySections = (sections: SectionedIds): KeybindSection[] =>
  sections.filter((group) => group.ids.length > 0).map((group) => group.section)

export const idsInSection = (sections: SectionedIds, section: KeybindSection): readonly string[] =>
  sections.find((group) => group.section === section)?.ids ?? []

export function hasOverrides(overrides: Readonly<Record<string, unknown>> | undefined) {
  return Object.values(overrides ?? {}).some((value) => typeof value === "string")
}

const FLAG_ORDER = ["ctrl", "alt", "shift", "meta"] as const

export function chordSignatures(chords: readonly Keybind[]): string[] {
  return chords
    .map((chord) => [...FLAG_ORDER.filter((flag) => chord[flag]), ...(chord.key ? [chord.key] : [])].join("+"))
    .filter((signature) => signature.length > 0)
}

export type KeyCapture = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"])
const NAMED_KEYS: Readonly<Record<string, string>> = { ",": "comma", "+": "plus", " ": "space" }

const keyToken = (key: string) => NAMED_KEYS[key] ?? key.toLowerCase()

export function captureKeybind(event: KeyCapture, mac: boolean): string | undefined {
  if (MODIFIER_KEYS.has(event.key)) return undefined
  const token = keyToken(event.key)
  if (!token) return undefined
  const flags: Array<[boolean, string]> = [
    [mac ? event.metaKey : event.ctrlKey, "mod"],
    [mac && event.ctrlKey, "ctrl"],
    [!mac && event.metaKey, "meta"],
    [event.altKey, "alt"],
    [event.shiftKey, "shift"],
  ]
  return [...flags.filter(([on]) => on).map(([, name]) => name), token].join("+")
}

export function isClearingKey(event: KeyCapture) {
  const bare = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
  return bare && (event.key === "Backspace" || event.key === "Delete")
}

export type KeybindUsage = ReadonlyMap<string, readonly Titled[]>

export function buildUsage(bindings: ReadonlyArray<{ entry: Titled; signatures: readonly string[] }>): KeybindUsage {
  return bindings.reduce((usage, { entry, signatures }) => {
    signatures.forEach((signature) => usage.set(signature, [...(usage.get(signature) ?? []), entry]))
    return usage
  }, new Map<string, Titled[]>())
}

export function conflictingTitles(usage: KeybindUsage, signatures: readonly string[], selfId: string): string[] {
  const clashes = new Map<string, string>()
  signatures
    .flatMap((signature) => usage.get(signature) ?? [])
    .filter((holder) => holder.id !== selfId)
    .forEach((holder) => clashes.set(holder.id, holder.title))
  return [...clashes.values()]
}

export function resolveKeybind(input: {
  id: string
  custom: string | undefined
  live: string | undefined
  catalog: string | undefined
}): string | undefined {
  if (input.id === PALETTE_COMMAND) return input.custom ?? PALETTE_FALLBACK_KEYBIND
  if (typeof input.custom === "string") return input.custom
  return input.live || input.catalog
}
