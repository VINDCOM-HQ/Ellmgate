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
