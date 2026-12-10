import { createHash } from "node:crypto"
import { uuidV7 } from "@vindcom/platform-core/http/request-id"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import { isContentFilterType } from "#lib/content-filter-form.ts"
import { isAttachmentType } from "#lib/attachment-policy.ts"

export type RuleRecord = { readonly [key: string]: unknown }

export type RuleIdProblem = {
  readonly index: number
  readonly ruleId: string
  readonly reason: "repeated" | "not_held"
}

export type RuleIdAssignment = {
  readonly rules: RuleRecord[]
  readonly problems: readonly RuleIdProblem[]
}

export type RuleIdGenerator = () => string

const CONTENT_FIELDS = [
  "permission",
  "pattern",
  "intent",
  "pathPattern",
  "recursive",
  "force",
  "urlPattern",
  "envPattern",
  "action",
] as const

const DERIVATION_DOMAIN = "ellmgate-policy-rule"

export function isRuleRecord(value: unknown): value is RuleRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isPermissionRule(value: unknown): value is RuleRecord {
  return isRuleRecord(value) && typeof value.permission === "string"
}

export function carriesRuleIds(type: string): boolean {
  return !isContentFilterType(type) && !isAttachmentType(type)
}

export function newRuleId(): string {
  return uuidV7()
}

export function ruleContentKey(rule: RuleRecord): string {
  return JSON.stringify(
    CONTENT_FIELDS.map((field) => (field === "pattern" ? (rule.pattern ?? "*") : (rule[field] ?? null))),
  )
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function derivedRuleId(...parts: readonly string[]): string {
  const digest = createHash("sha256").update([DERIVATION_DOMAIN, ...parts].join("\u0000")).digest()
  const bytes = Uint8Array.from(digest.subarray(0, 16), (byte, index) => {
    if (index === 6) return 0x80 | (byte & 0x0f)
    if (index === 8) return 0x80 | (byte & 0x3f)
    return byte
  })
  const text = hex(bytes)
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20, 32)}`
}

function withRuleId(rule: RuleRecord, ruleId: string): RuleRecord {
  const { ruleId: _previous, ...content } = rule
  return { ...content, ruleId }
}

function heldRuleIds(stored: readonly unknown[]): ReadonlyMap<string, string> {
  return new Map(
    stored.flatMap((rule): [string, string][] => {
      const ruleId = isRuleRecord(rule) ? PolicyRuleId.of(rule) : undefined
      return ruleId !== undefined && isRuleRecord(rule) ? [[ruleId, ruleContentKey(rule)]] : []
    }),
  )
}

function suppliedProblems(incoming: readonly RuleRecord[], held: ReadonlyMap<string, string>): RuleIdProblem[] {
  return incoming.flatMap((rule, index): RuleIdProblem[] => {
    const ruleId = PolicyRuleId.of(rule)
    if (ruleId === undefined) return []
    const first = incoming.findIndex((other) => PolicyRuleId.of(other) === ruleId)
    if (first < index) return [{ index, ruleId, reason: "repeated" }]
    return held.has(ruleId) ? [] : [{ index, ruleId, reason: "not_held" }]
  })
}

export function assignRuleIds(
  incoming: readonly RuleRecord[],
  stored: readonly unknown[],
  generate: RuleIdGenerator = newRuleId,
): RuleIdAssignment {
  const held = heldRuleIds(stored)
  const problems = suppliedProblems(incoming, held)
  const supplied = new Set(incoming.flatMap((rule) => PolicyRuleId.of(rule) ?? []))
  const reusable = [...held.entries()].filter(([ruleId]) => !supplied.has(ruleId))
  const assigned = incoming.reduce<{ readonly claimed: ReadonlySet<string>; readonly rules: RuleRecord[] }>(
    (state, rule) => {
      const key = ruleContentKey(rule)
      const own = PolicyRuleId.of(rule)
      const kept =
        own !== undefined
          ? held.get(own) === key
            ? own
            : undefined
          : reusable.find(([ruleId, content]) => content === key && !state.claimed.has(ruleId))?.[0]
      const ruleId = kept ?? generate()
      return { claimed: new Set([...state.claimed, ruleId]), rules: [...state.rules, withRuleId(rule, ruleId)] }
    },
    { claimed: new Set(), rules: [] },
  )
  return { rules: assigned.rules, problems }
}

export function freshRuleIds(type: string, rules: readonly unknown[], generate: RuleIdGenerator = newRuleId): unknown[] {
  if (!carriesRuleIds(type)) return [...rules]
  return rules.map((rule) => (isPermissionRule(rule) ? withRuleId(rule, generate()) : rule))
}

export function storedRuleIds(rules: unknown): string[] {
  return Array.isArray(rules) ? rules.flatMap((rule) => PolicyRuleId.of(rule) ?? []) : []
}

export function deliveredRuleIds(policyId: string, rules: unknown): unknown[] {
  if (!Array.isArray(rules)) return []
  return rules.reduce<{ readonly seen: ReadonlySet<string>; readonly rules: unknown[] }>(
    (state, rule, index) => {
      if (!isPermissionRule(rule)) return { ...state, rules: [...state.rules, rule] }
      const stored = PolicyRuleId.of(rule)
      const ruleId =
        stored !== undefined && !state.seen.has(stored)
          ? stored
          : derivedRuleId(policyId, "rule", String(index), ruleContentKey(rule))
      return { seen: new Set([...state.seen, ruleId]), rules: [...state.rules, withRuleId(rule, ruleId)] }
    },
    { seen: new Set(), rules: [] },
  ).rules
}

export function controlRuleId(policyId: string, controlId: string, index: number, rule: RuleRecord): string {
  return derivedRuleId(policyId, "control", controlId, String(index), ruleContentKey(rule))
}

export type ToolPermissionIdentity = {
  readonly id?: string
  readonly roleId: string
  readonly toolId: string
  readonly pattern: string | null
  readonly action: string
}

export function toolPermissionRuleId(row: ToolPermissionIdentity): string {
  return derivedRuleId("tool_permission", row.id ?? "", row.roleId, row.toolId, row.pattern ?? "*", row.action)
}

export function distinctRuleIds<T extends { readonly ruleId: string }>(rules: readonly T[]): T[] {
  return rules.reduce<{ readonly counts: ReadonlyMap<string, number>; readonly rules: T[] }>(
    (state, rule) => {
      const seen = state.counts.get(rule.ruleId) ?? 0
      const ruleId = seen === 0 ? rule.ruleId : derivedRuleId(rule.ruleId, "repeat", String(seen))
      return {
        counts: new Map([...state.counts, [rule.ruleId, seen + 1]]),
        rules: [...state.rules, ruleId === rule.ruleId ? rule : { ...rule, ruleId }],
      }
    },
    { counts: new Map(), rules: [] },
  ).rules
}
