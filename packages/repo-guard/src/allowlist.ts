import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { matchesGlob } from "./glob"
import { FILE_RULE_IDS, type FileRuleId, type Finding } from "./types"

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")

const MatchSchema = z.union([
  z.object({ literal: z.string().min(1).max(500) }).strict(),
  z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
])

const LineRangeSchema = z
  .object({ from: z.number().int().min(1), to: z.number().int().min(1) })
  .strict()
  .refine((range) => range.from <= range.to, "from must not be after to")

export const AllowEntrySchema = z
  .object({
    path: z.string().min(1).max(300),
    match: MatchSchema.optional(),
    lines: LineRangeSchema.optional(),
    reason: z.string().trim().min(15).max(500),
    owner: z.string().regex(/^@[A-Za-z0-9-]+(?:\/[A-Za-z0-9_.-]+)?$/),
    added: IsoDate,
    expires: IsoDate.optional(),
  })
  .strict()

export const AllowlistFileSchema = z
  .object({
    rule: z.enum(FILE_RULE_IDS),
    entries: z.array(AllowEntrySchema).max(2000),
  })
  .strict()

export type AllowEntry = z.infer<typeof AllowEntrySchema> & { readonly id: string; readonly rule: FileRuleId }
export type Allowlists = ReadonlyMap<FileRuleId, readonly AllowEntry[]>

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

function parseAllowlistFile(source: string, raw: unknown, expectedRule: string): AllowEntry[] {
  const result = AllowlistFileSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    throw new Error(`${source} is invalid: ${issues}`)
  }
  if (result.data.rule !== expectedRule) throw new Error(`${source} must be named ${result.data.rule}.json`)
  const rule = result.data.rule
  return result.data.entries.map((entry, index) => ({ ...entry, rule, id: `${source}#${index}` }))
}

export type AllowlistText = { readonly name: string; readonly text: string }

function parseAllowlistJson(source: string, text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${source} is not valid JSON`)
  }
}

export function parseAllowlistTexts(files: readonly AllowlistText[], label: string): AllowEntry[] {
  const names = files.filter((file) => file.name.endsWith(".json"))
  return [...names]
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    .flatMap((file) => {
      const source = `${label}/${file.name}`
      return parseAllowlistFile(source, parseAllowlistJson(source, file.text), file.name.slice(0, -5))
    })
}

export function loadAllowlistDir(dir: string, label: string): AllowEntry[] {
  if (!existsSync(dir)) return []
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }))
  return parseAllowlistTexts(files, label)
}

export function groupAllowlists(entries: readonly AllowEntry[]): Allowlists {
  return new Map(FILE_RULE_IDS.map((rule) => [rule, entries.filter((entry) => entry.rule === rule)]))
}

export function allowEntryMatches(entry: AllowEntry, found: Finding): boolean {
  if (entry.rule !== found.rule) return false
  if (entry.path !== found.path && !matchesGlob(entry.path, found.path)) return false
  if (entry.lines && (found.line < entry.lines.from || found.line > entry.lines.to)) return false
  if (!entry.match) return true
  return "literal" in entry.match
    ? found.match.includes(entry.match.literal)
    : sha256Hex(found.match) === entry.match.sha256
}

export function expiredEntries(entries: readonly AllowEntry[], today: string): AllowEntry[] {
  return entries.filter((entry) => entry.expires !== undefined && entry.expires < today)
}

export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}
