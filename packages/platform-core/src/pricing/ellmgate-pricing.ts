import type { License } from "@vindcom/platform-core/schemas/license"
import { COMMUNITY_EDITION_LIMITS, communityLimitsSentence, communityLimitsSummary } from "./edition-limits"

export const ELLMGATE_CONTACT_URL = "https://vindcom.com/contact"

export const MONTHS_PER_YEAR = 12

export type PricingEditionId = License.Tier

export type EnterpriseBandId = "1-10" | "11-50" | "51-200" | "201-500" | "501-plus"

export type EnterpriseBand = {
  id: EnterpriseBandId
  name: string
  employeeLabel: string
  minEmployees: number
  maxEmployees: number | null
  annualUsd: number | null
}

export const ELLMGATE_ENTERPRISE_TOP_BAND: EnterpriseBand = {
  id: "501-plus",
  name: "Enterprise (501+)",
  employeeLabel: "501+ employees",
  minEmployees: 501,
  maxEmployees: null,
  annualUsd: null,
}

export const ELLMGATE_ENTERPRISE_BANDS: readonly EnterpriseBand[] = [
  {
    id: "1-10",
    name: "Enterprise (1–10)",
    employeeLabel: "1–10 employees",
    minEmployees: 1,
    maxEmployees: 10,
    annualUsd: 2_500,
  },
  {
    id: "11-50",
    name: "Enterprise (11–50)",
    employeeLabel: "11–50 employees",
    minEmployees: 11,
    maxEmployees: 50,
    annualUsd: 7_500,
  },
  {
    id: "51-200",
    name: "Enterprise (51–200)",
    employeeLabel: "51–200 employees",
    minEmployees: 51,
    maxEmployees: 200,
    annualUsd: 20_000,
  },
  {
    id: "201-500",
    name: "Enterprise (201–500)",
    employeeLabel: "201–500 employees",
    minEmployees: 201,
    maxEmployees: 500,
    annualUsd: 40_000,
  },
  ELLMGATE_ENTERPRISE_TOP_BAND,
]

export const ELLMGATE_ENTERPRISE_CONTACT_SALES_LABEL = "Contact Sales"

export const ELLMGATE_ENTERPRISE_STATUS = "Launching soon"

export const ELLMGATE_ENTERPRISE_ENTRY_ANNUAL_USD = 2_500

export type PricingEdition = {
  id: PricingEditionId
  name: string
  priceLabel: string
  priceDetail: string
  summary: string
  highlights: readonly string[]
  ctaLabel: string
  ctaHref: string
  featured?: boolean
}

export type PricingFaqEntry = {
  question: string
  answer: string
}

export type PricingBaselineEntry = {
  label: string
  description: string
}

export const ELLMGATE_COMMUNITY_BASELINE: readonly PricingBaselineEntry[] = [
  {
    label: "Admin console and local sign-in",
    description: "Console accounts, sessions and the built-in sign-in for every client",
  },
  {
    label: "Gateway with quotas and budgets",
    description: "Every model call through your gateway, with daily and monthly limits and gateway budgets",
  },
  {
    label: "Models, personas and routing",
    description: `Per-role model approval, per-model pricing and optional persona routing rules. Community includes up to ${COMMUNITY_EDITION_LIMITS.models} models and the built-in personas plus ${COMMUNITY_EDITION_LIMITS.customPersonas} custom personas; Enterprise has no limit`,
  },
  {
    label: "Roles, policies and scopes",
    description: `Tool and resource policies at user, department, project and enterprise scope. Community includes up to ${COMMUNITY_EDITION_LIMITS.policies} policies with any number of rules each; Enterprise has no limit`,
  },
  {
    label: "Remote MCP servers",
    description: "Centrally registered MCP servers with encrypted shared or per-user credentials",
  },
  {
    label: "Device enrolment and signed configuration",
    description: "Revocable enrolment and Ed25519-signed configuration verified on every device",
  },
  {
    label: "Built-in sandbox and egress proxy",
    description: "Off, workspace or strict sandboxing for agent shell commands, with an allowlisting network proxy",
  },
  {
    label: "Usage and cost dashboards",
    description: "Usage and cost by user, model, department and cost centre",
  },
  {
    label: "Agent configuration",
    description: "Instructions, AGENTS.md, commands, skills, plugins, web search and context settings",
  },
  {
    label: "Integration keys",
    description: "An OpenAI-compatible gateway API for your own applications",
  },
  {
    label: "Audit event recording",
    description:
      "Sign-ins, user, credential and configuration changes, tool calls, model use and policy blocks, recorded into the hash-chained, append-only audit trail in the admin console, kept for at least 365 days and listed on the Audit Log page",
  },
  {
    label: "Local diagnostic logs",
    description:
      "App logs kept on each device, plus the admin console's and gateway's own service logs, for troubleshooting",
  },
  {
    label: "Session exports",
    description: "Export of agent sessions under your retention rules",
  },
]

export const ELLMGATE_COMMUNITY_COLUMN_NOTES: Readonly<Partial<Record<License.FeatureFlagKey, string>>> = {
  auditTrail: "Audit Log page",
  auditExport: "Console audit trail",
  observabilityLogs: "Local diagnostic logs on each device",
}

export function communityColumnNote(feature: License.FeatureFlagKey): string | null {
  return ELLMGATE_COMMUNITY_COLUMN_NOTES[feature] ?? null
}

const TIER_ORDER: Record<License.Tier, number> = {
  community: 0,
  enterprise: 1,
}

export function isFeatureIncludedInPricingColumn(minTier: License.Tier, column: PricingEditionId): boolean {
  return TIER_ORDER[minTier] <= TIER_ORDER[column]
}

export function formatPricingTierLabel(tier: License.Tier): string {
  return tier === "community" ? "Community" : "Enterprise"
}

export function formatBandAnnualPrice(band: EnterpriseBand): string {
  if (band.annualUsd === null) return ELLMGATE_ENTERPRISE_CONTACT_SALES_LABEL
  return `$${band.annualUsd.toLocaleString("en-US")}/year`
}

export function formatBandMonthlyPrice(band: EnterpriseBand): string {
  if (band.annualUsd === null) return ELLMGATE_ENTERPRISE_CONTACT_SALES_LABEL
  const monthly = band.annualUsd / MONTHS_PER_YEAR
  return `$${monthly.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/month`
}

export function resolveEnterpriseBandForEmployees(employees: number): EnterpriseBand {
  const match = ELLMGATE_ENTERPRISE_BANDS.find(
    (band) => employees >= band.minEmployees && (band.maxEmployees === null || employees <= band.maxEmployees),
  )
  return match ?? ELLMGATE_ENTERPRISE_TOP_BAND
}

export function formatEnterprisePlatformSummary(): string {
  return `Feature entitlement for your whole deployment, priced by organisation size from $${ELLMGATE_ENTERPRISE_ENTRY_ANNUAL_USD.toLocaleString("en-US")}/year. Agent fleet size is never gated by edition.`
}

export const ELLMGATE_PRICING_EDITIONS: readonly PricingEdition[] = [
  {
    id: "community",
    name: "Community",
    priceLabel: "$0",
    priceDetail: "Free to self-host",
    summary: `Fair-code edition: admin console, gateway, and agent fleet on your own infrastructure. No agent seat cap; ${communityLimitsSummary()}.`,
    highlights: [
      "Core admin console, gateway, and agent fleet",
      "Tamper-evident audit trail and local diagnostic logs",
      "Console assistant for administrators",
      "MCP, personas, skills, and policies",
      `Up to ${COMMUNITY_EDITION_LIMITS.models} models, ${COMMUNITY_EDITION_LIMITS.customPersonas} custom personas and ${COMMUNITY_EDITION_LIMITS.policies} policies`,
      "Fair-code licence for internal use",
    ],
    ctaLabel: "Activate Community",
    ctaHref: "/license#license-activation",
    featured: true,
  },
  {
    id: "enterprise",
    name: "Enterprise",
    priceLabel: ELLMGATE_ENTERPRISE_STATUS,
    priceDetail: "Pricing will be announced at launch",
    summary:
      "A feature entitlement for your whole deployment, adding identity, compliance and observability. Agent fleet size is never gated by edition.",
    highlights: [
      "Everything in Community",
      "Unlimited models, custom personas and policies",
      "Single sign-on through your identity provider",
      "Content scanning, data protection and the advisor",
      "HiveMind Wiki (coming soon)",
      "Ellmgate bots for Slack, Teams and Discord",
      "Shadow AI discovery and evaluations",
      "Audit trail verification and audit events in the OS log",
      "Centralised operational logs, observability and SIEM export",
      "Priority support",
    ],
    ctaLabel: "Register interest",
    ctaHref: ELLMGATE_CONTACT_URL,
  },
]

export const ELLMGATE_PRICING_FAQ: readonly PricingFaqEntry[] = [
  {
    question: "What are the Community limits?",
    answer: `${communityLimitsSentence()} The built-in personas never count, and a policy can hold any number of rules. If a deployment goes over a limit, for example when an Enterprise licence ends, nothing is deleted: the oldest models and custom personas stay in use, the newer ones are paused until you remove some or activate Enterprise, and every policy stays enforced.`,
  },
  {
    question: "What is the HiveMind Wiki?",
    answer:
      "The HiveMind Wiki is an Enterprise LLM wiki, coming soon. It builds governed, department-scoped knowledge from consented session evidence and sources you approve, with a trust engine deciding what is published. It runs as its own service with its own database next to the admin console, and you manage it from the wiki pages in the console.",
  },
  {
    question: "Is Community really free?",
    answer:
      "Yes. Community is fair-code software under the Ellmgate Fair-Code License. You can self-host it, read and change the source, and run it without charge for your organisation's internal business, for personal use or for non-commercial use. Selling it, hosting it as a paid service for others or white-labelling it needs a commercial agreement.",
  },
  {
    question: "Can a service provider run Ellmgate for its customers?",
    answer:
      "Ellmgate is single-tenant: one deployment serves one organisation, so each customer needs its own deployment. You may manage Ellmgate inside a customer's own environment for their internal use, and charge for consulting, implementation and support. Selling access to Ellmgate, running it as a paid service for several customers or white-labelling it needs a commercial agreement. Contact contact@vindcom.com.au for partner terms.",
  },
  {
    question: "Is Ellmgate self-hosted?",
    answer:
      "Yes. Ellmgate is a single-tenant, self-hosted deployment on your infrastructure. Your data, provider keys and configuration stay in your environment.",
  },
  {
    question: "What does each edition record for audit and logs?",
    answer:
      "Every edition records audit events, including sign-ins, user, credential and configuration changes, tool calls, model use and policy blocks, into the admin console's hash-chained, append-only audit trail, kept for at least 365 days. App logs stay on each device, and the admin console and gateway keep their own service logs, in every edition. Enterprise adds audit trail verification and gap reports, writes audit events to the Windows Event Log, the macOS unified log or the Linux journal and syslog for your security team's collectors, collects device and gateway app logs centrally in the console with configurable retention, and exports audit events and logs to your SIEM.",
  },
  {
    question: "When is Enterprise available?",
    answer: `Enterprise is launching soon, and pricing will be announced at launch. Community is available today. To hear when Enterprise launches, register your interest at ${ELLMGATE_CONTACT_URL}.`,
  },
]

export const ELLMGATE_PRICING_TAGLINE =
  "Fair-code Community is free to self-host today. Enterprise, adding identity, compliance and observability across your whole deployment, is launching soon."

export const ELLMGATE_PRICING_FOOTNOTE =
  "Fair-code, self-hosted and single-tenant · Two editions: Community and Enterprise · Enterprise pricing will be announced at launch · Agent fleet size never gated by edition"
