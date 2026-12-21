import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { TRIGGER_ACTIONS, TRIGGER_EVENTS, type TriggerEvent, type TriggerKind } from "#lib/personas/trigger-labels.ts"

export { TRIGGER_ACTIONS, TRIGGER_EVENTS, type TriggerEvent, type TriggerKind }

export type Interpreter = AgentHarness.CheckScript["interpreter"]

export interface CheckScriptForm {
  name: string
  interpreter: Interpreter
  content: string
}

export interface TriggerForm {
  event: TriggerEvent
  kind: TriggerKind
  script: string
  persona: string
  prompt: string
  text: string
}

export interface HarnessForm {
  enabled: boolean
  workingRules: string
  toolSetLimited: boolean
  toolSet: string[]
  toolGuidance: { tool: string; text: string }[]
  delegationSet: boolean
  delegationTargetsLimited: boolean
  delegationTargets: string[]
  delegationMode: "read_only" | "write"
  requireScope: boolean
  maxDepth: string
  maxParallel: string
  skills: string[]
  checkScripts: CheckScriptForm[]
  triggers: TriggerForm[]
  maxSteps: string
  wallTimeMinutes: string
  maxRetries: string
  improvementMode: AgentHarness.Improvement["mode"]
  candidates: string
  spendCeilingUsd: string
  lessonsEnabled: boolean
  maxKept: string
}

export type HarnessIssue = { readonly path: string; readonly message: string }

export type HarnessResult =
  | { readonly ok: true; readonly harness: AgentHarness.Definition | null }
  | { readonly ok: false; readonly issues: readonly HarnessIssue[] }

export const INTERPRETERS: readonly Interpreter[] = ["sh", "bash", "pwsh", "python", "node"]

const DEFAULT_CANDIDATES = 2

const DEFAULT_LESSONS_KEPT = 20

const text = (value: number | undefined): string => (value === undefined ? "" : String(value))

export function emptyTrigger(): TriggerForm {
  return { event: "before_finish", kind: "remind", script: "", persona: "", prompt: "", text: "" }
}

export function emptyCheckScript(): CheckScriptForm {
  return { name: "", interpreter: "sh", content: "" }
}

function triggerForm(trigger: AgentHarness.Trigger): TriggerForm {
  const base = { ...emptyTrigger(), event: trigger.event, kind: trigger.action.kind }
  if (trigger.action.kind === "run_script") return { ...base, script: trigger.action.script }
  if (trigger.action.kind === "delegate_check") {
    return { ...base, persona: trigger.action.persona, prompt: trigger.action.prompt }
  }
  return { ...base, text: trigger.action.text }
}

export function harnessForm(harness: AgentHarness.Definition | null | undefined): HarnessForm {
  const source = harness ?? { version: 1 }
  const delegation = source.delegation
  return {
    enabled: harness !== null && harness !== undefined,
    workingRules: source.workingRules ?? "",
    toolSetLimited: source.toolSet !== undefined,
    toolSet: [...(source.toolSet ?? [])],
    toolGuidance: Object.entries(source.toolGuidance ?? {}).map(([tool, guidance]) => ({ tool, text: guidance })),
    delegationSet: delegation !== undefined,
    delegationTargetsLimited: delegation?.targets !== undefined,
    delegationTargets: [...(delegation?.targets ?? [])],
    delegationMode: delegation?.mode ?? "write",
    requireScope: delegation?.requireScope ?? false,
    maxDepth: text(delegation?.maxDepth),
    maxParallel: text(delegation?.maxParallel),
    skills: [...(source.skills ?? [])],
    checkScripts: (source.checkScripts ?? []).map((script) => ({
      name: script.name,
      interpreter: script.interpreter,
      content: script.content,
    })),
    triggers: (source.triggers ?? []).map(triggerForm),
    maxSteps: text(source.limits?.maxSteps),
    wallTimeMinutes: text(source.limits?.wallTimeMinutes),
    maxRetries: text(source.limits?.maxRetries),
    improvementMode: source.improvement?.mode ?? "off",
    candidates: text(source.improvement?.candidates ?? DEFAULT_CANDIDATES),
    spendCeilingUsd: text(source.improvement?.spendCeilingUsd),
    lessonsEnabled: source.lessons?.enabled ?? false,
    maxKept: text(source.lessons?.maxKept ?? DEFAULT_LESSONS_KEPT),
  }
}

function numberOrUndefined(value: string): number | undefined | string {
  const trimmed = value.trim()
  if (trimmed === "") return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : trimmed
}

function defined<T extends Record<string, unknown>>(entries: T): Partial<T> | undefined {
  const kept = Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined))
  return Object.keys(kept).length === 0 ? undefined : (kept as Partial<T>)
}

function triggerValue(trigger: TriggerForm): unknown {
  if (trigger.kind === "run_script") return { event: trigger.event, action: { kind: trigger.kind, script: trigger.script.trim() } }
  if (trigger.kind === "delegate_check") {
    return { event: trigger.event, action: { kind: trigger.kind, persona: trigger.persona.trim(), prompt: trigger.prompt } }
  }
  return { event: trigger.event, action: { kind: trigger.kind, text: trigger.text } }
}

function delegationValue(form: HarnessForm): unknown {
  if (!form.delegationSet) return undefined
  return {
    ...(form.delegationTargetsLimited ? { targets: form.delegationTargets } : {}),
    ...defined({ maxDepth: numberOrUndefined(form.maxDepth), maxParallel: numberOrUndefined(form.maxParallel) }),
    mode: form.delegationMode,
    requireScope: form.requireScope,
  }
}

export function candidateHarness(form: HarnessForm, version: number): Record<string, unknown> {
  const guidance = form.toolGuidance.filter((entry) => entry.tool.trim() !== "" || entry.text.trim() !== "")
  return {
    version,
    ...(form.workingRules.trim() === "" ? {} : { workingRules: form.workingRules }),
    ...(form.toolSetLimited ? { toolSet: form.toolSet } : {}),
    ...(guidance.length === 0 ? {} : { toolGuidance: Object.fromEntries(guidance.map((entry) => [entry.tool.trim(), entry.text])) }),
    ...(form.delegationSet ? { delegation: delegationValue(form) } : {}),
    ...(form.skills.length === 0 ? {} : { skills: form.skills }),
    ...(form.checkScripts.length === 0
      ? {}
      : {
          checkScripts: form.checkScripts.map((script) => ({
            name: script.name.trim(),
            interpreter: script.interpreter,
            digest: AgentHarness.contentDigest(script.content),
            content: script.content,
          })),
        }),
    ...(form.triggers.length === 0 ? {} : { triggers: form.triggers.map(triggerValue) }),
    ...defined({
      limits: defined({
        maxSteps: numberOrUndefined(form.maxSteps),
        wallTimeMinutes: numberOrUndefined(form.wallTimeMinutes),
        maxRetries: numberOrUndefined(form.maxRetries),
      }),
    }),
    ...improvementValue(form),
    ...lessonsValue(form),
  }
}

function improvementValue(form: HarnessForm): Record<string, unknown> {
  const candidates = numberOrUndefined(form.candidates) ?? DEFAULT_CANDIDATES
  const spendCeilingUsd = numberOrUndefined(form.spendCeilingUsd)
  if (form.improvementMode === "off" && candidates === DEFAULT_CANDIDATES && spendCeilingUsd === undefined) return {}
  return { improvement: { mode: form.improvementMode, candidates, ...defined({ spendCeilingUsd }) } }
}

function lessonsValue(form: HarnessForm): Record<string, unknown> {
  const maxKept = numberOrUndefined(form.maxKept) ?? DEFAULT_LESSONS_KEPT
  if (!form.lessonsEnabled && maxKept === DEFAULT_LESSONS_KEPT) return {}
  return { lessons: { enabled: form.lessonsEnabled, maxKept } }
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, entry) =>
  entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
    : entry,
)

export function nextVersion(baseline: AgentHarness.Definition | null | undefined, form: HarnessForm): number {
  if (!baseline) return 1
  const unchanged = canonical(candidateHarness(form, baseline.version)) === canonical(baseline)
  return unchanged ? baseline.version : baseline.version + 1
}

export function harnessFromForm(form: HarnessForm, baseline: AgentHarness.Definition | null | undefined): HarnessResult {
  if (!form.enabled) return { ok: true, harness: null }
  const parsed = AgentHarness.Definition.safeParse(candidateHarness(form, nextVersion(baseline, form)))
  if (parsed.success) return { ok: true, harness: parsed.data }
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issueMessage(issue.path.map(String)) })),
  }
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
  workingRules: "Working rules must be at most 4,000 characters.",
  toolSet: "Each tool must be a tool name or a pattern ending in :* (at most 128 tools).",
  toolGuidance: "Tool guidance needs a tool name for each entry and at most 1,000 characters of guidance (64 tools at most).",
  "delegation.targets": "Delegation targets must be agent names (at most 32).",
  "delegation.maxDepth": "Levels below this persona must be a whole number from 0 to 2.",
  "delegation.maxParallel": "Its sub-agents at once must be a whole number from 1 to 16.",
  skills: "Skills must be skill names (at most 32).",
  checkScripts: "Each check script needs a name of lowercase letters, digits and hyphens, and at most 64 KB of content (16 scripts at most).",
  triggers: "Each trigger needs a check script name, an agent name with a prompt of at most 2,000 characters, or a reminder of at most 500 characters (16 triggers at most).",
  "limits.maxSteps": "Maximum steps must be a whole number from 1 to 200.",
  "limits.wallTimeMinutes": "Wall time must be a whole number of minutes from 1 to 1,440.",
  "limits.maxRetries": "Retries must be a whole number from 0 to 10.",
  "improvement.candidates": "Candidates must be a whole number from 1 to 4.",
  "improvement.spendCeilingUsd": "The spend ceiling must be more than 0 and at most 1,000 US dollars.",
  "lessons.maxKept": "Lessons kept must be a whole number from 0 to 50.",
}

export function issueMessage(path: readonly string[]): string {
  const two = path.slice(0, 2).join(".")
  return FIELD_LABELS[two] ?? FIELD_LABELS[path[0] ?? ""] ?? "Check the harness settings."
}
