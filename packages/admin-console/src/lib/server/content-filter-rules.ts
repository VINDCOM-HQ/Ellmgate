import { z } from "zod"
import { GatewayPolicyApi } from "@vindcom/platform-core/internal-api/gateway-policy"
import { compileContentFilterPattern, UNSUPPORTED_SYNTAX_MESSAGE } from "#lib/server/content-filter-syntax.ts"
import { CONTENT_FILTER_POLICY_TYPE } from "#lib/content-filter-form.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

export { UNSUPPORTED_SYNTAX_MESSAGE, CONTENT_FILTER_POLICY_TYPE }

export const CONTENT_FILTER_PROMPT_MAX_LENGTH = GatewayPolicyApi.CONTENT_FILTER_PROMPT_MAX_LENGTH

const MAX_PATTERN_LENGTH = 10_000
const MAX_REASON_LENGTH = 1_000

const SavableRule = z.object({
  pattern: z.string().min(1).max(MAX_PATTERN_LENGTH),
  reason: z.string().max(MAX_REASON_LENGTH).optional(),
})

const StoredRule = z.object({
  pattern: z.string(),
})

export interface ContentFilterPolicy {
  readonly id: string
  readonly type: string
  readonly rules: unknown
}

export interface ContentFilterDenial {
  readonly allow: false
}

export interface SkippedContentFilterRule {
  readonly policyId: string
  readonly ruleIndex: number
}

function savableRuleProblem(rule: unknown): string | null {
  const parsed = SavableRule.safeParse(rule)
  if (!parsed.success) {
    return `each rule needs a pattern of 1 to ${MAX_PATTERN_LENGTH} characters and an optional reason of up to ${MAX_REASON_LENGTH} characters`
  }
  const compiled = compileContentFilterPattern(parsed.data.pattern)
  return compiled.ok ? null : compiled.problem
}

export function contentFilterRulesProblem(rules: readonly unknown[]): string | null {
  for (const [index, rule] of rules.entries()) {
    const problem = savableRuleProblem(rule)
    if (problem) return `Rule ${index + 1}: ${problem}`
  }
  return null
}

export function savableContentFilterProblem(type: string, rules: unknown): string | null {
  if (type !== CONTENT_FILTER_POLICY_TYPE) return null
  return contentFilterRulesProblem(Array.isArray(rules) ? rules : [])
}

export function assertSavableContentFilterPolicy(type: string, rules: unknown): void {
  const problem = savableContentFilterProblem(type, rules)
  if (problem) throw validationError("rules", problem)
}

function ruleMatches(rule: unknown, prompt: string, onSkipped: () => void): boolean {
  const parsed = StoredRule.safeParse(rule)
  if (!parsed.success) return false
  const compiled = compileContentFilterPattern(parsed.data.pattern)
  if (!compiled.ok) {
    onSkipped()
    return false
  }
  return compiled.regex.test(prompt)
}

export function evaluateContentFilters(
  policies: readonly ContentFilterPolicy[],
  prompt: string,
  onSkipped: (rule: SkippedContentFilterRule) => void,
): ContentFilterDenial | null {
  for (const policy of policies) {
    if (policy.type !== CONTENT_FILTER_POLICY_TYPE) continue
    const rules: readonly unknown[] = Array.isArray(policy.rules) ? policy.rules : []
    for (const [ruleIndex, rule] of rules.entries()) {
      if (ruleMatches(rule, prompt, () => onSkipped({ policyId: policy.id, ruleIndex }))) return { allow: false }
    }
  }
  return null
}
