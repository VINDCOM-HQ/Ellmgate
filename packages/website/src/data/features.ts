import { COMMUNITY_EDITION_LIMITS } from "@vindcom/platform-core/pricing/edition-limits"
import type { FeatureIconName } from "@/lib/feature-icons"

export type Edition = "community" | "enterprise"

export interface Feature {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly icon: FeatureIconName
  readonly edition: Edition
  readonly comingSoon?: boolean
}

export const communityFeatures: readonly Feature[] = [
  {
    id: "models",
    title: "Models and routing",
    body: `Approve the models each role can reach, set per-model pricing, and add routing rules to personas when you want requests sent to different models. Provider keys stay on your gateway and never reach a device. Community includes up to ${COMMUNITY_EDITION_LIMITS.models} models and the built-in personas plus ${COMMUNITY_EDITION_LIMITS.customPersonas} custom personas; Enterprise has no limit.`,
    icon: "cpu",
    edition: "community",
  },
  {
    id: "access",
    title: "Roles and policies",
    body: `Roles, tool policies that allow, ask or deny, and resource policies that protect secrets and sensitive paths, scoped to users, departments, projects or the whole enterprise. Community includes up to ${COMMUNITY_EDITION_LIMITS.policies} policies with any number of rules each; Enterprise has no limit.`,
    icon: "users",
    edition: "community",
  },
  {
    id: "gateway",
    title: "One gateway for every request",
    body: "Every model call goes through your gateway, which enforces quotas and budgets and records usage. Integration keys give your own apps an OpenAI-compatible API under the same rules.",
    icon: "shield",
    edition: "community",
  },
  {
    id: "mcp",
    title: "Tools over MCP",
    body: "Register remote MCP servers once, over streamable HTTP, with shared or per-user OAuth credentials encrypted at rest and never shown to users.",
    icon: "plug",
    edition: "community",
  },
  {
    id: "devices",
    title: "Enrolled devices, signed config",
    body: "A revocable enrolment binds each device to your deployment. Agents pull configuration signed with Ed25519 and verify it against the key pinned at enrolment.",
    icon: "key",
    edition: "community",
  },
  {
    id: "sandbox",
    title: "Built-in sandbox",
    body: "With sandbox policy set to workspace or strict, agent shell commands run in Ellmgate's sandbox: its bundled AppContainer and Job Object sandbox on Windows, Seatbelt on macOS and bubblewrap on Linux, with network access only through its own allowlisting proxy.",
    icon: "box",
    edition: "community",
  },
  {
    id: "usage",
    title: "Usage, quotas and budgets",
    body: "Daily and monthly limits per user and role, gateway budgets, and usage and cost broken down by user, model, department and cost centre.",
    icon: "chart",
    edition: "community",
  },
  {
    id: "agent-config",
    title: "Agent configuration, centrally",
    body: "Instructions, AGENTS.md, commands, skills, personas, plugins, web search and context settings are managed in the console and pushed to every agent.",
    icon: "wand",
    edition: "community",
  },
  {
    id: "audit",
    title: "Tamper-evident audit trail",
    body: "Sign-ins, user, credential and configuration changes, tool calls, model use and policy blocks are recorded in the admin console's hash-chained, append-only audit trail, kept for at least 365 days. App logs stay on each device for troubleshooting.",
    icon: "scroll",
    edition: "community",
  },
] as const

export const enterpriseFeatures: readonly Feature[] = [
  {
    id: "sso",
    title: "Single sign-on",
    body: "Sign in through Entra ID, Google, Okta, Auth0, Keycloak or any OIDC provider, and map identity-provider groups to roles.",
    icon: "fingerprint",
    edition: "enterprise",
  },
  {
    id: "scanning",
    title: "Content scanning and data protection",
    body: "Secret, prompt-injection, PCI and PII scanning on input and output, covering card numbers, national ID and tax numbers, passports and bank details. Redact, block or audit, with canary tokens to catch system-prompt leaks.",
    icon: "scan",
    edition: "enterprise",
  },
  {
    id: "hivemind",
    title: "HiveMind Wiki",
    body: "A governed LLM wiki of enterprise knowledge, derived from agent sessions and curated over time so your agents understand more of the business, with a trust engine deciding what becomes shared knowledge, and who may use it across users, departments, projects, and the enterprise.",
    icon: "scroll",
    edition: "enterprise",
    comingSoon: true,
  },
  {
    id: "bots",
    title: "Ellmgate bots for Slack, Teams and Discord",
    body: "Add Ellmgate bots to your Slack, Teams and Discord workspaces. Each message runs as the person who sent it, under their own roles and limits.",
    icon: "chat",
    edition: "enterprise",
  },
  {
    id: "fleet",
    title: "Shadow AI and evaluations",
    body: "Find unsanctioned AI tools across your fleet, and test models and personas with repeatable evaluation suites before you approve them.",
    icon: "eye",
    edition: "enterprise",
  },
  {
    id: "observability",
    title: "Audit, observability and SIEM",
    body: "Hash-chain verification and gap reports, audit events written to the Windows Event Log, macOS unified log or Linux journal and syslog for your security tools, device and gateway logs collected centrally in the console, the gateway request log, session observability, alerts and export to your SIEM.",
    icon: "beaker",
    edition: "enterprise",
  },
] as const
