export type ChangeArea = "core" | "tui" | "app" | "tauri" | "sdk" | "extensions/vscode"

export type ChangeEntry = {
  hash: string
  author: string | null
  message: string
  areas: ReadonlySet<ChangeArea>
}

export const WATCHED_PATHS = [
  "packages/ellmgate-engine",
  "packages/ellmgate-tui",
  "packages/sdk",
  "packages/desktop",
  "sdks/vscode",
] as const

const AREA_PREFIXES: readonly (readonly [string, ChangeArea])[] = [
  ["packages/ellmgate-tui/", "tui"],
  ["packages/ellmgate-engine/", "core"],
  ["packages/desktop/src-tauri/", "tauri"],
  ["packages/desktop/", "app"],
  ["packages/sdk/", "sdk"],
  ["sdks/vscode/", "extensions/vscode"],
]

const SECTION_BY_AREA: Readonly<Record<ChangeArea, string>> = {
  core: "Core",
  tui: "TUI",
  app: "Desktop",
  tauri: "Desktop",
  sdk: "SDK",
  "extensions/vscode": "Extensions",
}

const AREA_PRIORITY: readonly ChangeArea[] = ["core", "tui", "app", "tauri", "sdk", "extensions/vscode"]

export const SECTION_ORDER = ["Core", "TUI", "Desktop", "SDK", "Extensions"] as const

const HIDDEN_TITLE = /^(ignore|test|chore|ci|release):/i
const REVERT_TITLE = /^Revert "(.+)"$/

export const TAG_PREFIX = "ellmgate-v"

export function asTag(version: string): string {
  return version.startsWith(TAG_PREFIX) ? version : `${TAG_PREFIX}${version}`
}

export function asRef(ref: string): string {
  return ref === "HEAD" ? ref : asTag(ref)
}

export function stripTagPrefix(tag: string): string {
  return tag.startsWith(TAG_PREFIX) ? tag.slice(TAG_PREFIX.length) : tag
}

export function firstLine(message: string): string {
  return message.split("\n")[0] ?? ""
}

export function isHiddenTitle(title: string): boolean {
  return HIDDEN_TITLE.test(title)
}

export function areaOfFile(file: string): ChangeArea | undefined {
  return AREA_PREFIXES.find(([prefix]) => file.startsWith(prefix))?.[1]
}

export function areasOfFiles(files: readonly string[]): ReadonlySet<ChangeArea> {
  return new Set(files.map(areaOfFile).filter((area): area is ChangeArea => area !== undefined))
}

export function sectionOf(areas: ReadonlySet<ChangeArea>): string {
  const lead = AREA_PRIORITY.find((area) => areas.has(area))
  return lead ? SECTION_BY_AREA[lead] : "Core"
}

function revertTarget(title: string): string | undefined {
  return REVERT_TITLE.exec(title)?.[1]
}

function counterpartOf(title: string): string {
  return revertTarget(title) ?? `Revert "${title}"`
}

export function dropRevertedPairs<T extends { message: string }>(entries: readonly T[]): T[] {
  const kept = entries.reduce((open, entry) => {
    const counterpart = counterpartOf(entry.message)
    if (open.has(counterpart)) {
      const remaining = new Map(open)
      remaining.delete(counterpart)
      return remaining
    }
    return new Map(open).set(entry.message, entry)
  }, new Map<string, T>())
  return [...kept.values()]
}

export function creditFor(author: string | null, team: readonly string[]): string {
  if (!author || team.includes(author)) return ""
  return ` (@${author})`
}

export function bulletFor(text: string, author: string | null, team: readonly string[]): string {
  return `- ${text}${creditFor(author, team)}`
}

export function renderSections(
  entries: readonly ChangeEntry[],
  summaries: readonly string[],
  team: readonly string[],
): string[] {
  const placed = entries.map((entry, index) => ({
    section: sectionOf(entry.areas),
    line: bulletFor(summaries[index] ?? entry.message, entry.author, team),
  }))
  return SECTION_ORDER.flatMap((section) => {
    const lines = placed.filter((item) => item.section === section).map((item) => item.line)
    return lines.length === 0 ? [] : [`## ${section}`, ...lines]
  })
}

export type ContributorCommit = { login: string | null; message: string }

export function collectContributors(
  commits: readonly ContributorCommit[],
  team: readonly string[],
): ReadonlyMap<string, ReadonlySet<string>> {
  return commits.reduce((found, commit) => {
    const title = firstLine(commit.message)
    if (!commit.login || team.includes(commit.login) || isHiddenTitle(title)) return found
    const titles = new Set(found.get(commit.login) ?? []).add(title)
    return new Map(found).set(commit.login, titles)
  }, new Map<string, ReadonlySet<string>>())
}

export function renderThanks(contributors: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  if (contributors.size === 0) return []
  const plural = contributors.size > 1 ? "s" : ""
  const people = [...contributors].flatMap(([login, titles]) => [
    `- @${login}:`,
    ...[...titles].map((title) => `  - ${title}`),
  ])
  return ["", `**Thank you to ${contributors.size} community contributor${plural}:**`, ...people]
}

export function inBatches<T>(items: readonly T[], size: number): T[][] {
  const count = Math.ceil(items.length / size)
  return Array.from({ length: count }, (_, index) => items.slice(index * size, (index + 1) * size))
}
