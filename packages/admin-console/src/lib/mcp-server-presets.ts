import { ADDITIONAL_MCP_SERVER_PRESETS } from "./mcp-server-presets-additions"
export type {
  McpServerFormState,
  McpServerPreset,
  McpServerPresetCategory,
  McpServerPresetCategoryId,
  McpServerPresetGroup,
  McpServerPresetId,
} from "./mcp-server-preset-types"
import type {
  McpServerFormState,
  McpServerPreset,
  McpServerPresetCategory,
  McpServerPresetGroup,
  McpServerPresetId,
} from "./mcp-server-preset-types"

export const MCP_SERVER_PRESET_CATEGORIES: readonly McpServerPresetCategory[] = [
  {
    id: "source-control",
    label: "Source control & CI",
    description: "Repositories, pull requests, pipelines, and wikis.",
  },
  {
    id: "work-tracking",
    label: "Work tracking",
    description: "Issues, sprints, projects, and team workflows.",
  },
  {
    id: "knowledge-comms",
    label: "Knowledge & comms",
    description: "Docs, wikis, databases, channels, and messages.",
  },
  {
    id: "automation",
    label: "Automation",
    description: "Run approved workflows as agent tools.",
  },
  {
    id: "observability-platform",
    label: "Observability & platform",
    description: "Errors, logs, metrics, deployments, and edge infrastructure.",
  },
  {
    id: "data-databases",
    label: "Data & databases",
    description: "Managed platforms, schemas, and database queries.",
  },
  {
    id: "design",
    label: "Design",
    description: "Design files, components, and design-to-code context.",
  },
  {
    id: "developer-tools",
    label: "Developer tools",
    description: "Documentation lookup, browser automation, and web research.",
  },
  {
    id: "business",
    label: "Business & billing",
    description: "Customers, payments, and revenue operations.",
  },
]

const GITHUB_PRESET: McpServerPreset = {
  id: "github",
  category: "source-control",
  label: "GitHub",
  description: "Repositories, issues, pull requests, and code search via GitHub's hosted MCP server.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/github.svg",
  docsUrl: "https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md",
  setupHints: [
    "Use GitHub's hosted endpoint — no local install required.",
    "Authenticate with OAuth on the agent, or add a fine-grained PAT in HTTP headers.",
    "Append /readonly to the URL for read-only tool access.",
  ],
  defaults: {
    name: "github",
    description: "GitHub repositories, issues, and pull requests",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "Authorization: Bearer ",
    url: "https://api.githubcopilot.com/mcp/",
    enabled: true,
  },
}

const N8N_PRESET: McpServerPreset = {
  id: "n8n",
  category: "automation",
  label: "n8n",
  description: "Run approved n8n workflows as agent tools from your instance.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/n8n.svg",
  docsUrl: "https://docs.n8n.io/advanced-ai/mcp/accessing-n8n-mcp-server/",
  setupHints: [
    "In n8n, open Settings → Instance-level MCP and enable MCP access.",
    "Replace the hostname with your n8n instance URL.",
    "Paste the MCP access token alone, or use Authorization: Bearer <token> in HTTP headers.",
    "Mark each workflow as Available in MCP before agents can invoke it.",
  ],
  defaults: {
    name: "n8n",
    description: "n8n workflow automation",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "Authorization: Bearer ",
    url: "https://your-n8n.example.com/mcp-server/http",
    enabled: true,
  },
}

const ATLASSIAN_PRESET: McpServerPreset = {
  id: "atlassian",
  category: "work-tracking",
  label: "Atlassian",
  description: "Jira, Confluence, and Compass via Atlassian Rovo MCP.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/atlassian.svg",
  docsUrl:
    "https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/",
  setupHints: [
    "Requires an Atlassian Cloud site with Jira and/or Confluence.",
    "Agents authenticate with OAuth 2.1, or use an API token if your admin allows machine access.",
    "Use the v2 endpoint — v1 remains supported until 1 March 2027 but v2 carries the current tool set.",
  ],
  defaults: {
    name: "atlassian",
    description: "Atlassian Jira, Confluence, and Compass",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.atlassian.com/v2/mcp",
    enabled: true,
  },
}

const LINEAR_PRESET: McpServerPreset = {
  id: "linear",
  category: "work-tracking",
  label: "Linear",
  description: "Issues, projects, and team workflows via Linear's hosted MCP server.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/linear.svg",
  docsUrl: "https://linear.app/docs/mcp",
  setupHints: [
    "Use Linear's hosted endpoint — no local install required.",
    "Agents authenticate with OAuth when connecting to the MCP server.",
    "Requires a Linear workspace with MCP access enabled for your organization.",
  ],
  defaults: {
    name: "linear",
    description: "Linear issues, projects, and workflows",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.linear.app/mcp",
    enabled: true,
  },
}

const NOTION_PRESET: McpServerPreset = {
  id: "notion",
  category: "knowledge-comms",
  label: "Notion",
  description: "Pages, databases, and workspace content via Notion's hosted MCP server.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/notion.svg",
  docsUrl: "https://developers.notion.com/docs/mcp",
  setupHints: [
    "Use Notion's hosted endpoint — no local install required.",
    "Agents authenticate with OAuth when connecting to the MCP server.",
    "Grant the integration access to the pages and databases agents should use.",
  ],
  defaults: {
    name: "notion",
    description: "Notion pages, databases, and workspace search",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.notion.com/mcp",
    enabled: true,
  },
}

const SLACK_PRESET: McpServerPreset = {
  id: "slack",
  category: "knowledge-comms",
  label: "Slack",
  description: "Channels, messages, and workspace search via Slack's hosted MCP server.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/slack.svg",
  docsUrl: "https://docs.slack.dev/ai/slack-mcp-server/",
  setupHints: [
    "Use Slack's hosted endpoint — no local install required.",
    "Agents authenticate with OAuth when connecting to the MCP server.",
    "Install the MCP app to your Slack workspace and approve requested scopes.",
  ],
  defaults: {
    name: "slack",
    description: "Slack channels, messages, and search",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.slack.com/mcp",
    enabled: true,
  },
}

const SENTRY_PRESET: McpServerPreset = {
  id: "sentry",
  category: "observability-platform",
  label: "Sentry",
  description: "Issues, releases, and error monitoring via Sentry's hosted MCP server.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/sentry.svg",
  docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
  setupHints: [
    "Use Sentry's hosted endpoint — no local install required.",
    "Agents authenticate with OAuth when connecting to the MCP server.",
    "Requires access to the Sentry organization and projects agents should query.",
  ],
  defaults: {
    name: "sentry",
    description: "Sentry issues, releases, and error monitoring",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.sentry.dev/mcp",
    enabled: true,
  },
}

const CONTEXT7_PRESET: McpServerPreset = {
  id: "context7",
  category: "developer-tools",
  label: "Context7",
  description: "Up-to-date library and framework documentation for coding agents.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/context7.svg",
  docsUrl: "https://context7.com/docs",
  setupHints: [
    "Use Context7's hosted endpoint — no local install required.",
    "Optional: add CONTEXT7_API_KEY in HTTP headers for higher rate limits.",
    "Use /mcp/oauth instead of /mcp if your client supports OAuth authentication.",
  ],
  defaults: {
    name: "context7",
    description: "Context7 documentation lookup",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "CONTEXT7_API_KEY: ",
    url: "https://mcp.context7.com/mcp",
    enabled: true,
  },
}

const FIGMA_PRESET: McpServerPreset = {
  id: "figma",
  category: "design",
  label: "Figma",
  description: "Design context, components, and layout for design-to-code workflows.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/figma.svg",
  docsUrl: "https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/",
  setupHints: [
    "Use Figma's hosted endpoint — no local install required.",
    "Agents authenticate with OAuth when connecting to the MCP server.",
    "Requires access to the Figma files and teams agents should read.",
  ],
  defaults: {
    name: "figma",
    description: "Figma design files and components",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.figma.com/mcp",
    enabled: true,
  },
}

const SUPABASE_PRESET: McpServerPreset = {
  id: "supabase",
  category: "data-databases",
  label: "Supabase",
  description: "Projects, Postgres databases, edge functions, and storage via Supabase MCP.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/supabase.svg",
  docsUrl: "https://supabase.com/docs/guides/getting-started/mcp",
  setupHints: [
    "Use Supabase's hosted endpoint — no local install required.",
    "Agents authenticate with OAuth when connecting to the MCP server.",
    "For local Supabase CLI instances, use http://localhost:54321/mcp instead.",
  ],
  defaults: {
    name: "supabase",
    description: "Supabase projects, databases, and edge functions",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.supabase.com/mcp",
    enabled: true,
  },
}

const VERCEL_PRESET: McpServerPreset = {
  id: "vercel",
  category: "observability-platform",
  label: "Vercel",
  description: "Deployments, runtime logs, and project configuration via Vercel MCP.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/vercel.svg",
  docsUrl: "https://vercel.com/docs/mcp",
  setupHints: [
    "Use Vercel's hosted endpoint — no local install required.",
    "Agents authenticate with OAuth when connecting to the MCP server.",
    "Currently read-only — agents can inspect deployments and logs, not mutate projects.",
  ],
  defaults: {
    name: "vercel",
    description: "Vercel deployments, logs, and project config",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.vercel.com",
    enabled: true,
  },
}

const CLOUDFLARE_PRESET: McpServerPreset = {
  id: "cloudflare",
  category: "observability-platform",
  label: "Cloudflare",
  description: "Workers, observability, DNS, and platform docs via Cloudflare MCP servers.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/cloudflare.svg",
  docsUrl: "https://github.com/cloudflare/mcp-server-cloudflare",
  setupHints: [
    "Cloudflare hosts multiple MCP endpoints — this preset uses the documentation server.",
    "Swap the URL for observability, Workers bindings, Radar, or Browser Rendering as needed.",
    "Agents authenticate with OAuth or API tokens depending on the endpoint.",
  ],
  defaults: {
    name: "cloudflare",
    description: "Cloudflare platform documentation and reference",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://docs.mcp.cloudflare.com/mcp",
    enabled: true,
  },
}

const DATADOG_PRESET: McpServerPreset = {
  id: "datadog",
  category: "observability-platform",
  label: "Datadog",
  description: "Logs, metrics, traces, incidents, and observability data via Datadog MCP.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/datadog.svg",
  docsUrl: "https://docs.datadoghq.com/mcp_server/setup/",
  setupHints: [
    "Use Datadog's hosted endpoint — no local install required.",
    "Replace the hostname with your Datadog site (for example mcp.datadoghq.eu for EU).",
    "Agents authenticate with OAuth or API/app keys depending on your client.",
  ],
  defaults: {
    name: "datadog",
    description: "Datadog logs, metrics, traces, and incidents",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.datadoghq.com/api/unstable/mcp-server/mcp",
    enabled: true,
  },
}

const STRIPE_PRESET: McpServerPreset = {
  id: "stripe",
  category: "business",
  label: "Stripe",
  description: "Customers, payments, and billing operations via Stripe's hosted MCP server.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/stripe.svg",
  docsUrl: "https://docs.stripe.com/mcp",
  setupHints: [
    "Use Stripe's hosted endpoint — OAuth is preferred when your client supports it.",
    "Alternatively, add a restricted secret key as Authorization: Bearer in HTTP headers.",
    "Use restricted keys with the minimum permissions agents need.",
  ],
  defaults: {
    name: "stripe",
    description: "Stripe customers, payments, and billing",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "Authorization: Bearer ",
    url: "https://mcp.stripe.com",
    enabled: true,
  },
}

const GITLAB_PRESET: McpServerPreset = {
  id: "gitlab",
  category: "source-control",
  label: "GitLab",
  description: "Repositories, issues, merge requests, and CI via GitLab's MCP server.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/gitlab.svg",
  docsUrl: "https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/",
  setupHints: [
    "Replace gitlab.com with your GitLab instance hostname if self-hosted.",
    "Requires GitLab 18.6+ with MCP enabled for your group or instance.",
    "Agents authenticate with OAuth or personal access tokens.",
  ],
  defaults: {
    name: "gitlab",
    description: "GitLab repositories, issues, and merge requests",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://gitlab.com/api/v4/mcp",
    enabled: true,
  },
}

const AZUREDEVOPS_PRESET: McpServerPreset = {
  id: "azuredevops",
  category: "source-control",
  label: "Azure DevOps",
  description: "Boards, repos, pipelines, and wikis via Microsoft's hosted Azure DevOps MCP.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/azuredevops.svg",
  docsUrl: "https://learn.microsoft.com/en-us/azure/devops/mcp-server/remote-mcp-server",
  setupHints: [
    "Replace your-organization with your Azure DevOps organization name.",
    "Agents authenticate with Microsoft Entra ID via browser-based OAuth.",
    "Remote MCP is in public preview — confirm availability for your organization.",
  ],
  defaults: {
    name: "azuredevops",
    description: "Azure DevOps boards, repos, pipelines, and wikis",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "https://mcp.dev.azure.com/your-organization",
    enabled: true,
  },
}

const FIRECRAWL_PRESET: McpServerPreset = {
  id: "firecrawl",
  category: "developer-tools",
  label: "Firecrawl",
  description: "Web scraping, crawling, and search for agent research workflows.",
  typeLabel: "Remote",
  logoSrc: "/assets/integrations/firecrawl.svg",
  docsUrl: "https://docs.firecrawl.dev/mcp-server",
  setupHints: [
    "Use Firecrawl's hosted endpoint — get an API key from firecrawl.dev.",
    "Add your API key as Authorization: Bearer in HTTP headers.",
    "Alternatively, run locally with npx firecrawl-mcp and FIRECRAWL_API_KEY in env.",
  ],
  defaults: {
    name: "firecrawl",
    description: "Firecrawl web scraping and search",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "Authorization: Bearer ",
    url: "https://mcp.firecrawl.dev/v2/mcp",
    enabled: true,
  },
}

const CORE_MCP_SERVER_PRESETS: readonly McpServerPreset[] = [
  GITHUB_PRESET,
  N8N_PRESET,
  ATLASSIAN_PRESET,
  LINEAR_PRESET,
  NOTION_PRESET,
  SLACK_PRESET,
  SENTRY_PRESET,
  CONTEXT7_PRESET,
  FIGMA_PRESET,
  SUPABASE_PRESET,
  VERCEL_PRESET,
  CLOUDFLARE_PRESET,
  DATADOG_PRESET,
  STRIPE_PRESET,
  GITLAB_PRESET,
  AZUREDEVOPS_PRESET,
  FIRECRAWL_PRESET,
]

export const MCP_SERVER_PRESETS: readonly McpServerPreset[] = [
  ...CORE_MCP_SERVER_PRESETS,
  ...ADDITIONAL_MCP_SERVER_PRESETS,
]

export function emptyMcpServerForm(): McpServerFormState {
  return {
    name: "",
    description: "",
    type: "remote",
    command: "",
    args: "",
    envText: "",
    secretsText: "",
    headersText: "",
    url: "",
    enabled: true,
  }
}

export function getMcpServerPresetGroups(): readonly McpServerPresetGroup[] {
  return MCP_SERVER_PRESET_CATEGORIES.flatMap((category) => {
    const presets = MCP_SERVER_PRESETS.filter((preset) => preset.category === category.id)
    if (presets.length === 0) {
      return []
    }
    return [{ category, presets }]
  })
}

export function getMcpServerPresetById(id: McpServerPresetId): McpServerPreset {
  const preset = MCP_SERVER_PRESETS.find((entry) => entry.id === id)
  if (!preset) {
    throw new Error("Unknown MCP server preset")
  }
  return preset
}

export function presetToMcpServerForm(preset: McpServerPreset): McpServerFormState {
  return { ...preset.defaults }
}

export function isMcpServerPresetConfigured(preset: McpServerPreset, serverNames: readonly string[]): boolean {
  const target = preset.defaults.name.trim().toLowerCase()
  return serverNames.some((name) => name.trim().toLowerCase() === target)
}
