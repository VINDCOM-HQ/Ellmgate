export type PageHelpEntry = {
  route: string
  title: string
  summary: string
}

const PAGE_HELP: PageHelpEntry[] = [
  {
    route: "/",
    title: "Dashboard",
    summary:
      "Overview of token usage, fleet health, and recent activity. Use chart toggles for bar, line, or ring views and day/month/year ranges.",
  },
  {
    route: "/usage",
    title: "Usage",
    summary:
      "Token and cost attribution by day, model, user, agent, or department. Filter by date range and export chargeback reports.",
  },
  {
    route: "/agents",
    title: "Agent Fleet",
    summary:
      "Registered Ellmgate agents with online/stale/offline status from heartbeats. Purge offline agents or inspect per-agent usage.",
  },
  {
    route: "/observability/sessions",
    title: "Session Activity",
    summary:
      "Gateway, WebUI, console assistant, and agent sessions with token totals, errors, tool-call counts, and models used. Filter by Console Assistant vs WebUI. Open a session for traces and audit events.",
  },
  {
    route: "/users",
    title: "Users",
    summary: "Tenant users with their roles, department assignments and integration keys.",
  },
  {
    route: "/roles",
    title: "Roles",
    summary: "RBAC roles with permission flags controlling console and API access, and who holds each role.",
  },
  {
    route: "/models",
    title: "Models",
    summary: "LLM provider configurations, pricing, role allowlists, and credentials distributed to agents.",
  },
  {
    route: "/personas",
    title: "Personas",
    summary:
      "Managed AI agent definitions: system prompt, model strategy, routing rules, and permissions pushed to agents. Console assistant assignment is configured under System → Console Assistant.",
  },
  {
    route: "/policies",
    title: "Policies",
    summary: "File, network, and environment permission policies evaluated by the agent permission engine.",
  },
  {
    route: "/console-assistant",
    title: "Console Assistant",
    summary:
      "Assign the persona that powers the admin console AI panel, and choose the documentation pages it may search. Personas define prompt and model; Models controls LLM availability and role access. Official Ellmgate docs stay included.",
  },
  {
    route: "/advisor",
    title: "Advisor",
    summary:
      "Pre-tool-call safety checks for agent commands: sensitivity, check categories, safe-command bypass lists, and extra high-risk tool names added to the built-in defaults.",
  },
  {
    route: "/audit-trail",
    title: "Audit Trail",
    summary: "Administrative and agent audit events with actor, action, resource, and timestamp for compliance review.",
  },
  {
    route: "/departments",
    title: "Departments",
    summary:
      "Organizational hierarchy for chargeback: codes, cost centres, GL accounts, budget owners, and IdP mapping rules.",
  },
  {
    route: "/integration-access-keys",
    title: "Integration Keys",
    summary:
      "Human-assigned API keys for external integrations (n8n, LangChain, etc.) with role bindings, model allowlists, and revocation.",
  },
  {
    route: "/skills",
    title: "Skills",
    summary: "Managed skill packages distributed to agents for specialized workflows and tool bundles.",
  },
  {
    route: "/commands",
    title: "Commands",
    summary: "Slash commands and prompt templates pushed to agents for repeatable admin or developer workflows.",
  },
  {
    route: "/mcp-servers",
    title: "MCP Servers",
    summary: "Model Context Protocol server definitions with connection settings distributed to the agent fleet.",
  },
  {
    route: "/memory",
    title: "Context and sessions",
    summary:
      "Automatic compaction, its threshold and model, output pruning, how long conversations are kept on computers and on the server, and workspace memory.",
  },
  {
    route: "/observability/explore",
    title: "Explore",
    summary:
      "Cross-domain keyword search across sessions, traces, service logs, audit events, and usage for investigations.",
  },
  {
    route: "/evals",
    title: "Evaluations",
    summary: "Eval suites, cases, scheduled runs, and regression baselines for model and persona quality gates.",
  },
  {
    route: "/shadow-ai",
    title: "Shadow AI",
    summary: "Discovered unsanctioned AI usage and policy findings from network or endpoint telemetry integrations.",
  },
  {
    route: "/sandbox-policies",
    title: "Sandbox Policies",
    summary: "Execution sandbox rules limiting filesystem, network, and subprocess access for agent commands.",
  },
  {
    route: "/elevated-execution",
    title: "Elevated execution",
    summary:
      "Whether the agent may run commands and use files while Ellmgate runs with administrator or root rights; Refuse is the default.",
  },
  {
    route: "/security",
    title: "Security",
    summary:
      "Tenant security posture: observability content access, term masking, secrets scanning, and related controls.",
  },
  {
    route: "/settings",
    title: "Settings",
    summary:
      "Deployment-wide settings in sections: tenant, sign-in sessions, encryption and keys, config signing, enrolled devices, session exports, network proxy, email, logging and system status.",
  },
  {
    route: "/wiki",
    title: "Wiki",
    summary: "Governed knowledge base for your organization.",
  },
]

export function formatPageHelpForPrompt(entry: PageHelpEntry): string {
  return `Page help (${entry.title}): ${entry.summary}`
}

function normalizeRoute(route: string): string {
  if (!route || route === "/") return "/"
  const trimmed = route.replace(/\/+$/, "")
  return trimmed.length === 0 ? "/" : trimmed
}

export function getPageHelp(route: string): PageHelpEntry | null {
  const normalized = normalizeRoute(route)
  const exact = PAGE_HELP.find((entry) => entry.route === normalized)
  if (exact) return exact

  const prefixMatches = PAGE_HELP.filter(
    (entry) => entry.route !== "/" && normalized.startsWith(`${entry.route}/`),
  ).sort((a, b) => b.route.length - a.route.length)
  return prefixMatches[0] ?? null
}

export function listPageHelpRoutes(): string[] {
  return PAGE_HELP.map((entry) => entry.route)
}
