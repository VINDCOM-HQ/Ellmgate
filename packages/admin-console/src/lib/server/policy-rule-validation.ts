import { z } from "zod"
import { Policy } from "@vindcom/platform-core/schemas/policy"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import { isContentFilterType } from "#lib/content-filter-form.ts"
import { AttachmentPolicyRuleShape, isAttachmentType } from "#lib/attachment-policy.ts"
import { savableAttachmentRules } from "#lib/server/attachment-policy-rules.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

const Glob = z.string().trim().min(1).max(1024)

export const PermissionPolicyRule = z.strictObject({
  ruleId: PolicyRuleId.Schema.optional(),
  permission: z.string().trim().min(1).max(256),
  pattern: Glob.default("*"),
  intent: Policy.IntentKind.optional(),
  pathPattern: Glob.optional(),
  recursive: z.boolean().optional(),
  force: z.boolean().optional(),
  urlPattern: Glob.optional(),
  envPattern: Glob.optional(),
  action: Policy.Action,
})
export type PermissionPolicyRule = z.infer<typeof PermissionPolicyRule>

export const ContentFilterRuleInput = z.strictObject({
  pattern: z.string().min(1).max(10_000),
  reason: z.string().max(1_000).optional(),
})

export const PolicyRuleInput = z.union([PermissionPolicyRule, ContentFilterRuleInput, AttachmentPolicyRuleShape])
export type PolicyRuleInput = z.infer<typeof PolicyRuleInput>

const MAX_RULES = 500

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function savablePolicyRules(type: string, rules: readonly unknown[]): Record<string, unknown>[] {
  if (isContentFilterType(type)) return rules.filter(isRecord)
  if (isAttachmentType(type)) return savableAttachmentRules(rules)
  if (rules.length > MAX_RULES) throw validationError("rules", `A policy can hold at most ${MAX_RULES} rules`)
  return rules.map((rule, index) => {
    const parsed = PermissionPolicyRule.safeParse(rule)
    if (parsed.success) return { ...parsed.data, action: Policy.normalised(parsed.data.action) }
    const field = parsed.error.issues[0]?.path.join(".") || "rule"
    const message =
      field === "ruleId"
        ? "Not a valid rule id. Leave ruleId out to add a new rule."
        : "Not valid. Actions are allow, ask, ask_every_time or deny."
    throw validationError(`rules.${index}.${field}`, message)
  })
}
