import { CATEGORIES, normaliseCategoryId, normaliseCategoryIds, type CategoryId } from "@ellmgate-ai/web-categories"

export interface CategoryRow {
  readonly id: CategoryId
  readonly label: string
  readonly limited: boolean
  readonly help: string
  readonly selected: boolean
}

export interface CategoryPackInfo {
  readonly version: string
  readonly sha256: string
  readonly entryCount: number
  readonly createdAt: string
}

export function categoryRows(selected: readonly string[]): CategoryRow[] {
  const chosen = new Set(normaliseCategoryIds(selected))
  return CATEGORIES.map((category) => ({
    id: category.id,
    label: category.label,
    limited: category.limited,
    help: category.help,
    selected: chosen.has(category.id),
  }))
}

export function toggleCategory(selected: readonly string[], id: CategoryId): CategoryId[] {
  const current = normaliseCategoryIds(selected)
  return current.includes(id) ? current.filter((existing) => existing !== id) : normaliseCategoryIds([...current, id])
}

export function categoryLabel(id: string): string {
  const canonical = normaliseCategoryId(id)
  return CATEGORIES.find((category) => category.id === canonical)?.label ?? id
}

export function shortSha256(sha256: string): string {
  return sha256.slice(0, 12)
}

export function packSummary(pack: CategoryPackInfo | null): string {
  if (pack === null) return "The category list is not available on this server, so categories cannot be checked."
  return `Category list version ${pack.version}, ${pack.entryCount.toLocaleString("en-AU")} entries.`
}

export type DomainTestVerdict =
  | "allowed"
  | "allowed_by_allowlist"
  | "allowed_by_safety_net"
  | "allowed_policy_off"
  | "blocked_custom_domain"
  | "blocked_category"
  | "blocked_threat_feed"
  | "blocked_unrecognised_host"
  | "blocked_not_allowlisted"

export interface DomainTestCategoryView {
  readonly id: string
  readonly label: string
}

export interface DomainTestResultView {
  readonly host: string
  readonly verdict: DomainTestVerdict
  readonly outcome: "allow" | "block" | "would_block"
  readonly detail: string | null
  readonly blockingCategory: DomainTestCategoryView | null
  readonly matchedPattern: string | null
  readonly categories: readonly DomainTestCategoryView[]
  readonly safetyNet: boolean
  readonly threatFeed: boolean
  readonly enforcement: "enforce" | "observe"
  readonly mode: "blocklist" | "allowlist"
  readonly packVersion: string | null
}

export type VerdictTone = "allowed" | "blocked" | "observed"

export interface VerdictView {
  readonly tone: VerdictTone
  readonly title: string
  readonly explanation: string
}

function blockedTitle(result: DomainTestResultView): string {
  return result.outcome === "would_block" ? "Would be blocked (observe only)" : "Blocked"
}

function blockedExplanation(result: DomainTestResultView): string {
  if (result.verdict === "blocked_custom_domain") {
    return `It matches your custom blocked domain ${result.matchedPattern ?? ""}.`.replace(" .", ".")
  }
  if (result.verdict === "blocked_category") {
    return `It is listed in the ${result.blockingCategory?.label ?? "a blocked"} category.`
  }
  if (result.verdict === "blocked_threat_feed") return "It is listed in one of your organisation's threat feeds."
  if (result.verdict === "blocked_unrecognised_host") {
    return "It is not a host name that can be checked against the blocked categories or threat feeds, so it is blocked to be safe."
  }
  return "The policy is in allowlist mode and this host is not on the allowed list."
}

export function verdictView(result: DomainTestResultView): VerdictView {
  if (result.outcome !== "allow") {
    const suffix =
      result.outcome === "would_block"
        ? " Observe only is on, so agents can still reach it and each attempt is recorded."
        : ""
    return {
      tone: result.outcome === "would_block" ? "observed" : "blocked",
      title: blockedTitle(result),
      explanation: `${blockedExplanation(result)}${suffix}`,
    }
  }
  const explanations: Record<string, string> = {
    allowed_by_allowlist: `It matches your allowed domain ${result.matchedPattern ?? ""}, which wins over every block rule.`,
    allowed_by_safety_net:
      "It is a business service on the Ellmgate safety net, so categories never block it. Custom blocked domains and threat feeds still apply.",
    allowed_policy_off: "The web access policy is switched off, so nothing is blocked.",
    allowed: "No rule in the saved policy blocks it.",
  }
  return { tone: "allowed", title: "Allowed", explanation: explanations[result.verdict] ?? explanations.allowed ?? "" }
}

export function canAllowDomain(result: DomainTestResultView, allowedDomains: readonly string[]): boolean {
  return result.outcome !== "allow" && !allowedDomains.includes(result.host)
}

export function withAllowedDomain(allowedDomains: readonly string[], host: string): string[] {
  return allowedDomains.includes(host) ? [...allowedDomains] : [...allowedDomains, host]
}

export function categoryReportText(result: DomainTestResultView): string {
  const listed = result.categories.map((category) => category.label).join(", ") || "none"
  return [
    "Ellmgate web category report",
    `Host: ${result.host}`,
    `Listed categories: ${listed}`,
    `Category list version: ${result.packVersion ?? "unknown"}`,
    "Suggested change: ",
  ].join("\n")
}
