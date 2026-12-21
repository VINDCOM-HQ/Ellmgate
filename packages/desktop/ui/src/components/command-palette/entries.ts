import type { SessionSearchMatch, Timestamp } from "@ellmgate-ai/sdk"
import type { CommandOption } from "@/context/actions/actions"
import { isFeatured } from "@/context/actions/registry"

export type PaletteEntry =
  | {
      kind: "command"
      id: string
      title: string
      description?: string
      keybind?: string
      category: string
      option: CommandOption
    }
  | { kind: "file"; id: string; title: string; category: string; path: string }
  | {
      kind: "session"
      id: string
      title: string
      description: string
      category: string
      directory: string
      sessionId: string
      archived?: Timestamp
      updated?: Timestamp
      textMatch?: SessionSearchMatch
    }

export type SessionHit = {
  directory: string
  id: string
  title: string
  description: string
  archived?: Timestamp
  updated?: Timestamp
  textMatch?: SessionSearchMatch
}

export const commandEntry = (option: CommandOption, category: string): PaletteEntry => ({
  kind: "command",
  id: `command:${option.id}`,
  title: option.title,
  description: option.description,
  keybind: option.keybind,
  category,
  option,
})

export const fileEntry = (path: string, category: string): PaletteEntry => ({
  kind: "file",
  id: `file:${path}`,
  title: path,
  category,
  path,
})

export const sessionEntry = (hit: SessionHit, category: string): PaletteEntry => ({
  kind: "session",
  id: `session:${hit.directory}:${hit.id}`,
  title: hit.title,
  description: hit.description,
  category,
  directory: hit.directory,
  sessionId: hit.id,
  archived: hit.archived,
  updated: hit.updated,
  textMatch: hit.textMatch,
})

export function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const firstIndex = new Map<string, number>()
  items.forEach((item, index) => {
    const key = keyOf(item)
    if (!firstIndex.has(key)) firstIndex.set(key, index)
  })
  return items.filter((item, index) => firstIndex.get(keyOf(item)) === index)
}

export const PALETTE_SHORTLIST = ["chat:start", "worktree:create", "chat:prev", "chat:next"] as const

export const PALETTE_LIMIT = 5

export function paletteCommands(options: readonly CommandOption[]) {
  return options.filter((option) => !option.disabled && !isFeatured(option.id) && option.id !== "files:find")
}

export function shortlistCommands(
  options: readonly CommandOption[],
  preferred: readonly string[] = PALETTE_SHORTLIST,
  limit = PALETTE_LIMIT,
) {
  const rank = (id: string) => preferred.indexOf(id)
  const chosen = options.filter((option) => rank(option.id) >= 0)
  if (chosen.length === 0) return options.slice(0, limit)
  return chosen.toSorted((left, right) => rank(left.id) - rank(right.id))
}

export function recentPaths(
  tabs: readonly string[],
  active: string | undefined,
  pathOf: (tab: string) => string | undefined,
  limit = PALETTE_LIMIT,
) {
  const ordered = active ? [active, ...tabs.filter((tab) => tab !== active)] : [...tabs]
  const paths = ordered.map(pathOf).filter((path): path is string => Boolean(path))
  return uniqueBy(paths, (path) => path).slice(0, limit)
}

export function topLevelFiles(nodes: ReadonlyArray<{ type: string; path: string }>, limit = PALETTE_LIMIT) {
  return nodes
    .filter((node) => node.type === "file")
    .map((node) => node.path)
    .toSorted((left, right) => left.localeCompare(right))
    .slice(0, limit)
}

export function workspaceDirectories(
  directory: string,
  project: { worktree: string; sandboxPaths?: readonly string[] } | undefined,
) {
  if (!project) return directory ? [directory] : []
  const known = [project.worktree, ...(project.sandboxPaths ?? [])]
  return directory && !known.includes(directory) ? [...known, directory] : known
}

export function sessionPath(directory: string, sessionId: string, encode: (value: string) => string) {
  return `/${encode(directory)}/session/${sessionId}`
}
