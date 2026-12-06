import { isAttachmentType } from "./attachment-policy"

export const CONTENT_FILTER_POLICY_TYPE = "content_filter"

export interface ContentFilterFormRule {
  pattern: string
  reason: string
}

export interface ContentFilterPayloadRule {
  pattern: string
  reason?: string
}

export function isContentFilterType(type: string): boolean {
  return type === CONTENT_FILTER_POLICY_TYPE
}

function textField(rule: unknown, field: "pattern" | "reason"): string {
  if (typeof rule !== "object" || rule === null) return ""
  const value: unknown = Reflect.get(rule, field)
  return typeof value === "string" ? value : ""
}

export function contentFilterFormRules(rules: unknown): ContentFilterFormRule[] {
  if (!Array.isArray(rules)) return []
  return rules.map((rule) => ({ pattern: textField(rule, "pattern"), reason: textField(rule, "reason") }))
}

export function contentFilterPayloadRules(rules: readonly ContentFilterFormRule[]): ContentFilterPayloadRule[] {
  return rules.map((rule) =>
    rule.reason.trim() === "" ? { pattern: rule.pattern } : { pattern: rule.pattern, reason: rule.reason },
  )
}

export function contentFilterFormProblem(rules: readonly ContentFilterFormRule[]): string | null {
  const blank = rules.findIndex((rule) => rule.pattern.trim() === "")
  return blank === -1 ? null : `Rule ${blank + 1}: enter a pattern or remove the row`
}

type PolicyRuleKind = "content_filter" | "attachment" | "permission"

function ruleKind(type: string): PolicyRuleKind {
  if (isContentFilterType(type)) return "content_filter"
  return isAttachmentType(type) ? "attachment" : "permission"
}

export function policyTypeChangeProblem(storedType: string, nextType: string, storedRuleCount: number): string | null {
  if (storedRuleCount === 0 || ruleKind(storedType) === ruleKind(nextType)) return null
  if (isAttachmentType(storedType) || isAttachmentType(nextType)) {
    return "Changing to or from an attachment policy would discard its rules. Create a new policy instead."
  }
  return "Changing between a content filter and a permission policy would discard its rules. Create a new policy instead."
}

export function formatContentFilterSummary(rules: unknown): string {
  const count = Array.isArray(rules) ? rules.length : 0
  if (count === 0) return "No rules"
  return `${count} blocking pattern${count === 1 ? "" : "s"}`
}
