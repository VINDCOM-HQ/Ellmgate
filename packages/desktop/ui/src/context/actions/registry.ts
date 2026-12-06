import type { Accessor } from "solid-js"
import { chordSignature, parseKeybind, type KeybindConfig } from "./keybind"

export type CommandSource = "palette" | "keybind" | "slash"

export interface CommandOption {
  id: string
  title: string
  description?: string
  category?: string
  keybind?: KeybindConfig
  slash?: string
  suggested?: boolean
  disabled?: boolean
  onSelect?: (source?: CommandSource) => void
  onHighlight?: () => (() => void) | void
}

export type CommandCatalogItem = {
  title: string
  description?: string
  category?: string
  keybind?: KeybindConfig
  slash?: string
}

export type CommandRegistration = {
  key?: string
  options: Accessor<CommandOption[]>
}

export const FEATURED_PREFIX = "featured:"

export const isFeatured = (id: string) => id.startsWith(FEATURED_PREFIX)

export function actionId(id: string) {
  return isFeatured(id) ? id.slice(FEATURED_PREFIX.length) : id
}

export function upsertCommandRegistration(registrations: CommandRegistration[], entry: CommandRegistration) {
  const others = entry.key === undefined ? registrations : registrations.filter((item) => item.key !== entry.key)
  return [entry, ...others]
}

export function firstById(options: readonly CommandOption[]) {
  const seen = new Set<string>()
  const kept = options.filter((option) => {
    if (seen.has(option.id)) return false
    seen.add(option.id)
    return true
  })
  const duplicates = options.filter((option) => !kept.includes(option)).map((option) => option.id)
  return { kept, duplicates }
}

export function catalogEntry(option: CommandOption): CommandCatalogItem {
  return {
    title: option.title,
    description: option.description,
    category: option.category,
    keybind: option.keybind,
    slash: option.slash,
  }
}

export function withSuggestions(options: readonly CommandOption[], suggestedCategory: string) {
  const promoted = options
    .filter((option) => option.suggested && !option.disabled)
    .map((option) => ({ ...option, id: FEATURED_PREFIX + option.id, category: suggestedCategory }))
  return [...promoted, ...options]
}

export function buildKeymap(options: readonly CommandOption[]) {
  const bound = options.filter((option) => !isFeatured(option.id) && !option.disabled && option.keybind)
  const pairs = bound.flatMap((option) =>
    parseKeybind(option.keybind ?? "")
      .filter((chord) => chord.key)
      .map((chord) => [chordSignature(chord), option] as const),
  )
  return pairs.reduce(
    (map, [signature, option]) => (map.has(signature) ? map : map.set(signature, option)),
    new Map<string, CommandOption>(),
  )
}

export function findCommand(options: readonly CommandOption[], id: string) {
  return options.find((option) => option.id === id || option.id === FEATURED_PREFIX + id)
}
