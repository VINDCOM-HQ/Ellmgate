export function normaliseDomainDraft(draft: string): string {
  return draft.trim().toLowerCase()
}

export function withDomain(domains: readonly string[], draft: string): readonly string[] {
  const domain = normaliseDomainDraft(draft)
  if (!domain || domains.includes(domain)) return domains
  return [...domains, domain]
}

export function withoutDomain(domains: readonly string[], domain: string): string[] {
  return domains.filter((entry) => entry !== domain)
}
