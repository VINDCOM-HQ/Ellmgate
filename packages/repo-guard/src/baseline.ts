import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { FILE_RULE_IDS, type FileRuleId } from "./types"

export const BaselineFileSchema = z
  .object({
    rule: z.enum(FILE_RULE_IDS),
    reason: z.string().trim().min(15).max(500),
    counts: z.record(z.string().min(1).max(400), z.number().int().positive()),
  })
  .strict()

export type BaselineFile = z.infer<typeof BaselineFileSchema>
export type Baselines = ReadonlyMap<FileRuleId, ReadonlyMap<string, number>>

export const BASELINE_REASON =
  "Legacy debt recorded when the rule was introduced; counts may only go down (ratchet). New code is checked line by line."

function parseBaseline(source: string, raw: unknown, expectedRule: string): BaselineFile {
  const result = BaselineFileSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    throw new Error(`${source} is invalid: ${issues}`)
  }
  if (result.data.rule !== expectedRule) throw new Error(`${source} must be named ${result.data.rule}.json`)
  return result.data
}

export function loadBaselineDir(dir: string, label: string): BaselineFile[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json") && name !== "secrets.json")
    .sort()
    .map((name) =>
      parseBaseline(`${label}/${name}`, JSON.parse(readFileSync(join(dir, name), "utf8")), name.slice(0, -5)),
    )
}

export function mergeBaselines(files: readonly BaselineFile[]): Baselines {
  return new Map(
    FILE_RULE_IDS.map((rule) => [
      rule,
      new Map(files.filter((file) => file.rule === rule).flatMap((file) => Object.entries(file.counts))),
    ]),
  )
}

export function baselineCount(baselines: Baselines, rule: FileRuleId, path: string): number {
  return baselines.get(rule)?.get(path) ?? 0
}

function sortedCounts(counts: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries([...counts.entries()].filter(([, count]) => count > 0).sort(([a], [b]) => (a < b ? -1 : 1)))
}

export function writeBaselineDir(dir: string, counts: ReadonlyMap<FileRuleId, ReadonlyMap<string, number>>): string[] {
  mkdirSync(dir, { recursive: true })
  return FILE_RULE_IDS.flatMap((rule) => {
    const ruleCounts = sortedCounts(counts.get(rule) ?? new Map())
    const path = join(dir, `${rule}.json`)
    if (Object.keys(ruleCounts).length === 0 && !existsSync(path)) return []
    const body: BaselineFile = { rule, reason: BASELINE_REASON, counts: ruleCounts }
    writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`)
    return [path]
  })
}

export function tightenCounts(
  current: Baselines,
  observed: ReadonlyMap<FileRuleId, ReadonlyMap<string, number>>,
): Map<FileRuleId, Map<string, number>> {
  return new Map(
    FILE_RULE_IDS.map((rule) => {
      const seen = observed.get(rule) ?? new Map<string, number>()
      const entries = [...(current.get(rule) ?? new Map<string, number>()).entries()].map(
        ([path, count]): [string, number] => [path, Math.min(count, seen.get(path) ?? 0)],
      )
      return [rule, new Map(entries.filter(([, count]) => count > 0))]
    }),
  )
}
