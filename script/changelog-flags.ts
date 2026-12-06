export const CHANGELOG_USAGE = [
  "Draft release notes from the commits between a release and a ref.",
  "",
  "  bun script/changelog.ts [--from <version>] [--to <ref>]",
  "",
  "  --from, -f   release to start after; the newest published GitHub release when left out",
  "  --to, -t     git ref to stop at; HEAD when left out",
  "  --help, -h   print this text",
].join("\n")

export type ChangelogRange = {
  readonly since?: string
  readonly until: string
  readonly wantsHelp: boolean
}

type Slot = "since" | "until" | "wantsHelp"

const SPELLINGS = new Map<string, Slot>([
  ["--from", "since"],
  ["-f", "since"],
  ["--to", "until"],
  ["-t", "until"],
  ["--help", "wantsHelp"],
  ["-h", "wantsHelp"],
])

function splitAssignment(token: string): string[] {
  const cut = token.indexOf("=")
  return token.startsWith("--") && cut > 2 ? [token.slice(0, cut), token.slice(cut + 1)] : [token]
}

function consume(tokens: readonly string[], at: number, range: ChangelogRange): ChangelogRange {
  const token = tokens[at]
  if (token === undefined) return range
  const slot = SPELLINGS.get(token)
  if (!slot) throw new Error(`changelog: unknown argument ${token}`)
  if (slot === "wantsHelp") return consume(tokens, at + 1, { ...range, wantsHelp: true })
  const value = tokens[at + 1]
  if (value === undefined || SPELLINGS.has(value)) throw new Error(`changelog: ${token} needs a value`)
  return consume(tokens, at + 2, { ...range, [slot]: value })
}

export function readChangelogRange(argv: readonly string[]): ChangelogRange {
  return consume(argv.flatMap(splitAssignment), 0, { until: "HEAD", wantsHelp: false })
}
