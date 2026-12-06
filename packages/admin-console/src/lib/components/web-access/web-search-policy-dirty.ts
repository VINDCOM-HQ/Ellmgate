import type { WebSearchPolicyForm } from "./web-search-policy-form"

export const UNSAVED_POLICY_PROMPT = "You have unsaved web search policy changes. Leave this page and discard them?"

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  if (leftSet.size !== rightSet.size) return false
  return [...leftSet].every((value) => rightSet.has(value))
}

export function isPolicyDirty(current: WebSearchPolicyForm, baseline: WebSearchPolicyForm): boolean {
  return !(
    current.mode === baseline.mode &&
    current.enabled === baseline.enabled &&
    current.enforcement === baseline.enforcement &&
    current.recordSearchTerms === baseline.recordSearchTerms &&
    current.allowLocalServices === baseline.allowLocalServices &&
    sameSet(current.blockedDomains, baseline.blockedDomains) &&
    sameSet(current.blockedCategories, baseline.blockedCategories) &&
    sameSet(current.allowedDomains, baseline.allowedDomains)
  )
}

export function withSavedAllowedDomains(
  baseline: WebSearchPolicyForm,
  allowedDomains: readonly string[],
): WebSearchPolicyForm {
  return { ...baseline, allowedDomains: [...allowedDomains] }
}
