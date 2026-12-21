import { z } from "zod"
import { errorMessageOf } from "@vindcom/platform-core/http/error-body"

export interface WebSearchPolicyForm {
  readonly mode: "blocklist" | "allowlist"
  readonly blockedDomains: readonly string[]
  readonly blockedCategories: readonly string[]
  readonly allowedDomains: readonly string[]
  readonly enabled: boolean
  readonly enforcement: "enforce" | "observe"
  readonly recordSearchTerms: boolean
  readonly allowLocalServices: boolean
}

export const DEFAULT_POLICY_FORM: WebSearchPolicyForm = {
  mode: "blocklist",
  blockedDomains: [],
  blockedCategories: [],
  allowedDomains: [],
  enabled: true,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}

const PolicyReply = z.object({
  data: z.object({
    mode: z.enum(["blocklist", "allowlist"]),
    blockedDomains: z.array(z.string()),
    blockedCategories: z.array(z.string()),
    allowedDomains: z.array(z.string()),
    enabled: z.boolean(),
    enforcement: z.enum(["enforce", "observe"]),
    recordSearchTerms: z.boolean(),
    allowLocalServices: z.boolean().optional(),
  }),
})

export function policyFormFromReply(body: unknown): WebSearchPolicyForm | null {
  const parsed = PolicyReply.safeParse(body)
  if (!parsed.success) return null
  const policy = parsed.data.data
  return {
    mode: policy.mode,
    blockedDomains: policy.blockedDomains,
    blockedCategories: policy.blockedCategories,
    allowedDomains: policy.allowedDomains,
    enabled: policy.enabled,
    enforcement: policy.enforcement,
    recordSearchTerms: policy.recordSearchTerms,
    allowLocalServices: policy.allowLocalServices !== false,
  }
}

export function buildPolicyUpdate(form: WebSearchPolicyForm) {
  return {
    mode: form.mode,
    blockedDomains: [...form.blockedDomains],
    blockedCategories: [...form.blockedCategories],
    allowedDomains: [...form.allowedDomains],
    enabled: form.enabled,
    enforcement: form.enforcement,
    recordSearchTerms: form.recordSearchTerms,
    allowLocalServices: form.allowLocalServices,
  }
}

export const POLICY_CHANGED_ELSEWHERE =
  "The policy was changed since this page loaded. Reload the page to see the latest policy, then make your change again."

const VERSION_REFUSALS: ReadonlySet<number> = new Set([412, 428])

export function policyWriteHeaders(etag: string | null): Record<string, string> {
  return etag ? { "Content-Type": "application/json", "If-Match": etag } : { "Content-Type": "application/json" }
}

export function policySaveFailureMessage(status: number, body: unknown, fallback: string): string {
  if (VERSION_REFUSALS.has(status)) return POLICY_CHANGED_ELSEWHERE
  return errorMessageOf(body, fallback)
}
