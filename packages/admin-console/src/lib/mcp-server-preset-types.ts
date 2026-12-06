export type McpServerPresetId =
  | "github"
  | "n8n"
  | "atlassian"
  | "linear"
  | "notion"
  | "slack"
  | "sentry"
  | "context7"
  | "figma"
  | "supabase"
  | "vercel"
  | "cloudflare"
  | "datadog"
  | "stripe"
  | "gitlab"
  | "azuredevops"
  | "firecrawl"
  | "bitbucket"
  | "asana"
  | "monday"
  | "clickup"
  | "googleworkspace"
  | "microsoftteams"
  | "zapier"
  | "make"
  | "newrelic"
  | "pagerduty"
  | "grafana"
  | "neon"
  | "mongodb"
  | "canva"
  | "tavily"
  | "semgrep"
  | "hubspot"
  | "salesforce"
  | "pricepertoken"
  | "elasticsearch"
  | "webflow"
  | "miro"
  | "square"
  | "paypal"
  | "airtable"
  | "circleci"
  | "shortcut"

export type McpServerPresetCategoryId =
  | "source-control"
  | "work-tracking"
  | "knowledge-comms"
  | "automation"
  | "observability-platform"
  | "data-databases"
  | "design"
  | "developer-tools"
  | "business"

export type McpServerFormState = {
  name: string
  description: string
  type: "remote"
  command: string
  args: string
  envText: string
  secretsText: string
  headersText: string
  url: string
  enabled: boolean
}

export type McpServerPreset = {
  id: McpServerPresetId
  category: McpServerPresetCategoryId
  label: string
  description: string
  typeLabel: string
  logoSrc?: string
  docsUrl: string
  setupHints: string[]
  defaults: McpServerFormState
}

export type McpServerPresetCategory = {
  id: McpServerPresetCategoryId
  label: string
  description: string
}

export type McpServerPresetGroup = {
  category: McpServerPresetCategory
  presets: readonly McpServerPreset[]
}
