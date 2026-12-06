import { z } from "zod"
import { Policy } from "@vindcom/platform-core/schemas/policy"
import { compareRuleRank, mostSpecific } from "#lib/server/rule-specificity.ts"

type PermissionValue = string | Record<string, string>

export type GatewayToolRule = {
  readonly permission: string
  readonly pattern: string
  readonly action: Policy.Action
  readonly intent?: string
}

const STAR = "*"
const ANY_ONE = "?"

function globMatches(value: string, glob: string): boolean {
  const text = [...value]
  const pattern = [...glob]
  let position = 0
  let cursor = 0
  let star = -1
  let consumed = 0
  while (position < text.length) {
    const symbol = pattern.at(cursor)
    if (symbol === STAR) {
      star = cursor
      consumed = position
      cursor += 1
    } else if (symbol !== undefined && (symbol === ANY_ONE || symbol === text.at(position))) {
      position += 1
      cursor += 1
    } else if (star >= 0) {
      cursor = star + 1
      consumed += 1
      position = consumed
    } else {
      return false
    }
  }
  return pattern.slice(cursor).every((symbol) => symbol === STAR)
}

type PersonaRule = { readonly permission: string; readonly pattern: string; readonly action: Policy.Action }

const EVERY_TARGET = "*"

function parsedAction(raw: string): Policy.Action {
  const parsed = Policy.Action.safeParse(raw)
  return parsed.success ? parsed.data : "deny"
}

function rulesOf(permission: string, value: PermissionValue): PersonaRule[] {
  if (typeof value === "string") return [{ permission, pattern: EVERY_TARGET, action: parsedAction(value) }]
  return Object.entries(value).map(([pattern, action]) => ({ permission, pattern, action: parsedAction(action) }))
}

function personaRules(permission: Record<string, PermissionValue>): PersonaRule[] {
  return Object.entries(permission).flatMap(([key, value]) => rulesOf(key, value))
}

export function isGatewayToolPermitted(
  toolId: string,
  permission: Record<string, PermissionValue> | null | undefined,
): boolean {
  if (!permission) return true
  const applicable = personaRules(permission).filter((rule) => globMatches(toolId, rule.permission))
  const blanket = mostSpecific(applicable.filter((rule) => rule.pattern === EVERY_TARGET))
  if (blanket === undefined || blanket.action !== "deny") return true
  return applicable.some((rule) => rule.action !== "deny" && compareRuleRank(rule, blanket) > 0)
}

export function filterPermittedToolIds(
  toolIds: readonly string[],
  permission: Record<string, PermissionValue> | null | undefined,
): string[] {
  return toolIds.filter((toolId) => isGatewayToolPermitted(toolId, permission))
}

const MANAGED_TARGET_FIELDS: Readonly<Record<string, string>> = {
  websearch: "query",
  webfetch: "url",
  task: "subagent_type",
}

const OPTIONAL_ARGUMENTS_SUFFIX = " *"
const ONLY_STARS = /^\*+$/

function normalisedTarget(text: string): string {
  return text.replaceAll("\\", "/")
}

function withoutOptionalArguments(pattern: string): string | undefined {
  return pattern.endsWith(OPTIONAL_ARGUMENTS_SUFFIX) ? pattern.slice(0, -OPTIONAL_ARGUMENTS_SUFFIX.length) : undefined
}

function patternVariants(pattern: string): string[] {
  const bare = withoutOptionalArguments(pattern)
  return bare === undefined ? [pattern] : [pattern, bare]
}

function textPatternMatches(text: string, pattern: string): boolean {
  return patternVariants(pattern).some((variant) => globMatches(text, variant))
}

function coversEveryTarget(pattern: string): boolean {
  return patternVariants(pattern).some((variant) => ONLY_STARS.test(variant))
}

function coversPattern(later: string, earlier: string): boolean {
  if (coversEveryTarget(later)) return true
  if (later.includes("?")) return later === earlier
  return patternVariants(earlier).every((variant) => globMatches(variant, later))
}

const ToolArguments = z.record(z.string(), z.json())

function parsedArguments(rawArguments: string): unknown {
  try {
    return JSON.parse(rawArguments)
  } catch {
    return null
  }
}

function targetValue(rawArguments: string, field: string): string {
  const parsed = ToolArguments.safeParse(parsedArguments(rawArguments))
  if (!parsed.success) return ""
  const value = parsed.data[field]
  return typeof value === "string" ? value : ""
}

export function gatewayToolTarget(toolId: string, rawArguments: string): string {
  const field = MANAGED_TARGET_FIELDS[toolId]
  return field === undefined ? "" : normalisedTarget(targetValue(rawArguments, field))
}

function normalisedRule(rule: GatewayToolRule): GatewayToolRule {
  return { permission: rule.permission, pattern: normalisedTarget(rule.pattern), action: rule.action }
}

export function policyRulesForTool(toolId: string, rules: readonly GatewayToolRule[]): GatewayToolRule[] {
  return rules.filter((rule) => rule.intent === undefined && globMatches(toolId, rule.permission)).map(normalisedRule)
}

export function policyActionForCall(toolId: string, target: string, rules: readonly GatewayToolRule[]): Policy.Action {
  const text = normalisedTarget(target)
  const governing = policyRulesForTool(toolId, rules)
    .filter((rule) => textPatternMatches(text, rule.pattern))
    .at(-1)
  return governing?.action ?? "allow"
}

export function policyPermitsCall(toolId: string, rawArguments: string, rules: readonly GatewayToolRule[]): boolean {
  return policyActionForCall(toolId, gatewayToolTarget(toolId, rawArguments), rules) !== "deny"
}

function permissionSurvives(rule: GatewayToolRule, later: readonly GatewayToolRule[]): boolean {
  return (
    rule.action !== "deny" && !later.some((next) => next.action === "deny" && coversPattern(next.pattern, rule.pattern))
  )
}

export function isGatewayToolAllowedByPolicy(toolId: string, rules: readonly GatewayToolRule[]): boolean {
  const governing = policyRulesForTool(toolId, rules)
  if (!governing.some((rule) => coversEveryTarget(rule.pattern))) return true
  return governing.some((rule, index) => permissionSurvives(rule, governing.slice(index + 1)))
}
