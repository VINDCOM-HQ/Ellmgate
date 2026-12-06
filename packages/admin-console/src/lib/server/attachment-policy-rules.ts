import type { GatewayPolicyApi } from "@vindcom/platform-core/internal-api/gateway-policy"
import { validationError } from "@vindcom/platform-core/http/api-error"
import {
  ATTACHMENT_LIMITS,
  AttachmentPolicyRule,
  isAttachmentType,
  storedAttachmentRule,
} from "#lib/attachment-policy.ts"

export const ATTACHMENT_GATEWAY_DEFAULTS: Readonly<GatewayPolicyApi.AttachmentPolicy> = {
  enabled: true,
  maxFileBytes: ATTACHMENT_LIMITS.maxFileBytes,
  maxTotalBytes: ATTACHMENT_LIMITS.maxTotalBytes,
  maxFileCount: ATTACHMENT_LIMITS.maxFileCount,
  allowedMimeTypes: [],
}

export interface StoredAttachmentPolicy {
  readonly id: string
  readonly rules: unknown
}

type ParsedAttachmentRules =
  | { readonly ok: true; readonly rules: AttachmentPolicyRule[] }
  | { readonly ok: false; readonly path: string; readonly message: string }

function parseAttachmentRules(rules: readonly unknown[]): ParsedAttachmentRules {
  if (rules.length !== 1) return { ok: false, path: "rules", message: "An attachment policy holds exactly one rule" }
  const parsed = AttachmentPolicyRule.safeParse(rules[0])
  if (parsed.success) return { ok: true, rules: [parsed.data] }
  const issue = parsed.error.issues[0]
  const field = issue?.path.join(".") || "rule"
  return { ok: false, path: `rules.0.${field}`, message: issue?.message ?? "Not a valid attachment rule" }
}

export function attachmentRulesProblem(rules: readonly unknown[]): string | null {
  const parsed = parseAttachmentRules(rules)
  return parsed.ok ? null : `${parsed.path}: ${parsed.message}`
}

export function savableAttachmentRules(rules: readonly unknown[]): AttachmentPolicyRule[] {
  const parsed = parseAttachmentRules(rules)
  if (parsed.ok) return parsed.rules
  throw validationError(parsed.path, parsed.message)
}

export function assertAttachmentPolicyUntargeted(
  type: string,
  roleIds: readonly string[],
  userIds: readonly string[],
): void {
  if (!isAttachmentType(type) || (roleIds.length === 0 && userIds.length === 0)) return
  throw validationError(
    roleIds.length > 0 ? "roleIds" : "userIds",
    "An attachment policy applies to the whole deployment, so it cannot target roles or users",
  )
}

function commonMimeTypes(lists: readonly string[][]): string[] | null {
  const restricting = lists.filter((list) => list.length > 0)
  if (restricting.length === 0) return []
  const [first = [], ...rest] = restricting
  const common = first.filter((type) => rest.every((list) => list.includes(type)))
  return common.length === 0 ? null : common
}

export function effectiveAttachmentPolicy(
  policies: readonly StoredAttachmentPolicy[],
  onUnreadable: (policyId: string) => void,
): GatewayPolicyApi.AttachmentPolicy {
  const parsed = policies.map((policy) => ({ id: policy.id, rule: storedAttachmentRule(policy.rules) }))
  const unreadable = parsed.find((entry) => entry.rule === null)
  if (unreadable !== undefined) {
    onUnreadable(unreadable.id)
    return { ...ATTACHMENT_GATEWAY_DEFAULTS, enabled: false, allowedMimeTypes: [] }
  }
  const rules = parsed.flatMap((entry) => (entry.rule === null ? [] : [entry.rule]))
  if (rules.length === 0) return { ...ATTACHMENT_GATEWAY_DEFAULTS, allowedMimeTypes: [] }
  const allowedMimeTypes = commonMimeTypes(rules.map((rule) => rule.allowedMimeTypes))
  return {
    enabled: allowedMimeTypes !== null && rules.every((rule) => rule.allowAttachments),
    maxFileBytes: Math.min(...rules.map((rule) => rule.maxFileBytes)),
    maxTotalBytes: Math.min(...rules.map((rule) => rule.maxTotalBytes)),
    maxFileCount: Math.min(...rules.map((rule) => rule.maxFileCount)),
    allowedMimeTypes: allowedMimeTypes ?? [],
  }
}
