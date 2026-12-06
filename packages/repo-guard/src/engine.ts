import { allowEntryMatches, type AllowEntry, type Allowlists } from "./allowlist"
import { analyze, type AnalyzedFile } from "./analysis"
import { baselineCount, type Baselines } from "./baseline"
import { FILE_RULES } from "./rules"
import type { FileRule, RuleContext } from "./rules/rule"
import { FILE_RULE_IDS, type FileRuleId, type Finding, type RuleId, type ScanFile } from "./types"

export type EngineMode = "diff" | "repo"
export type Scope = "community" | "all"

export type EngineOptions = {
  readonly mode: EngineMode
  readonly scope: Scope
  readonly skip: ReadonlySet<RuleId>
  readonly context: RuleContext
  readonly allowlists: Allowlists
  readonly baselines: Baselines
}

export type EngineResult = {
  readonly findings: readonly Finding[]
  readonly counts: ReadonlyMap<FileRuleId, ReadonlyMap<string, number>>
  readonly usedAllowEntries: ReadonlySet<string>
  readonly scannedFiles: number
}

const GENERATED_EXEMPT: ReadonlySet<FileRuleId> = new Set([
  "comments-ts",
  "comments-svelte",
  "comments-rust",
  "comments-sql",
  "comments-yaml",
  "comments-shell",
  "comments-powershell",
  "comments-toml",
  "comments-dockerfile",
  "comments-rpm-spec",
  "suppressions",
  "banned-ts",
  "banned-svelte",
  "banned-rust",
  "file-lines",
])

function ruleApplies(rule: FileRule, file: AnalyzedFile, options: EngineOptions): boolean {
  const settings = options.context.config.compiled[rule.id]
  if (!settings.enabled || options.skip.has(rule.id)) return false
  if (rule.communityOnly && !file.community) return false
  if (rule.needsText && !file.isText) return false
  if (file.isTest && !settings.tests) return false
  if (file.isGenerated && GENERATED_EXEMPT.has(rule.id)) return false
  return settings.included(file.path) && !settings.excluded(file.path)
}

function onAddedLine(found: Finding, file: AnalyzedFile): boolean {
  return found.line === 0 || file.addedLines === null || file.addedLines.has(found.line)
}

type RuleOutcome = {
  readonly reported: readonly Finding[]
  readonly count: number
  readonly used: readonly string[]
}

function allowEntryFor(entries: readonly AllowEntry[], found: Finding): AllowEntry | undefined {
  return entries.find((entry) => allowEntryMatches(entry, found))
}

function growthFinding(rule: FileRuleId, file: AnalyzedFile, baseline: number, count: number): Finding {
  return {
    rule,
    path: file.path,
    line: 0,
    message: `${count} findings where the ratchet baseline allows ${baseline}; fix the new ones or lower the count`,
    match: file.path,
    display: "",
  }
}

function evaluate(rule: FileRule, file: AnalyzedFile, options: EngineOptions): RuleOutcome {
  const raw = rule.check(file, options.context)
  const entries = options.allowlists.get(rule.id) ?? []
  const matched = raw.map((found) => ({ found, entry: allowEntryFor(entries, found) }))
  const open = matched.filter((item) => item.entry === undefined).map((item) => item.found)
  const used = matched.flatMap((item) => (item.entry ? [item.entry.id] : []))
  const baseline = baselineCount(options.baselines, rule.id, file.path)
  if (open.length <= baseline) return { reported: [], count: open.length, used }
  if (options.mode === "repo") return { reported: open, count: open.length, used }
  const added = open.filter((found) => onAddedLine(found, file))
  const reported = added.length > 0 || baseline === 0 ? added : [growthFinding(rule.id, file, baseline, open.length)]
  return { reported, count: open.length, used }
}

export function runEngine(files: readonly ScanFile[], options: EngineOptions): EngineResult {
  const config = options.context.config
  const inScope = files.filter((file) => options.scope === "all" || file.community)
  const counts = new Map<FileRuleId, Map<string, number>>(FILE_RULE_IDS.map((id) => [id, new Map()]))
  const used = new Set<string>()
  const findings: Finding[] = []
  for (const file of inScope) {
    const analyzed = analyze(file, config)
    for (const id of FILE_RULE_IDS) {
      const rule = FILE_RULES[id]
      if (!ruleApplies(rule, analyzed, options)) continue
      const outcome = evaluate(rule, analyzed, options)
      if (outcome.count > 0) counts.get(id)?.set(file.path, outcome.count)
      for (const entry of outcome.used) used.add(entry)
      findings.push(...outcome.reported)
    }
  }
  return { findings, counts, usedAllowEntries: used, scannedFiles: inScope.length }
}
