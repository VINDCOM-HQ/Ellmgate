export type MockTone = "green" | "gray" | "blue" | "amber" | "red" | "cyan"

export type MockAction = { readonly label: string; readonly danger?: boolean }

export type MockCell =
  | string
  | { readonly badge: string; readonly tone: MockTone; readonly lead?: string; readonly after?: string }
  | { readonly mono: string }
  | { readonly actions: readonly MockAction[] }

export type TablePage = {
  readonly title: string
  readonly desc: string
  readonly action?: string
  readonly headers: readonly string[]
  readonly rows: readonly (readonly MockCell[])[]
}

const on: MockCell = { badge: "Enabled", tone: "green" }
const off: MockCell = { badge: "Disabled", tone: "gray" }
const edit: MockCell = { actions: [{ label: "Delete", danger: true }] }

export const tablePages: Record<string, TablePage> = {
  "sandbox-policies": {
    title: "Sandbox Policies",
    desc: "Control how spawned shell commands are isolated on agent machines. Policies apply by hostname, role, or user — whichever is most restrictive wins.",
    action: "Create Policy",
    headers: ["Scope", "Target", "Mode", "Network", "Hosts", "Paths", "Created By", "Actions"],
    rows: [
      [
        { badge: "user", tone: "gray" },
        "sam@example.com",
        { badge: "workspace", tone: "amber" },
        "Blocked",
        "1",
        "1",
        "admin@example.com",
        edit,
      ],
      [
        { badge: "group", tone: "blue" },
        "Engineering",
        { badge: "strict", tone: "red" },
        "Allowed",
        "3",
        "2",
        "admin@example.com",
        edit,
      ],
      [
        { badge: "hostname", tone: "cyan" },
        "build-host-01",
        { badge: "off", tone: "gray" },
        "Blocked",
        "0",
        "0",
        "admin@example.com",
        edit,
      ],
    ],
  },
  personas: {
    title: "Agent Personas",
    desc: "Define AI personas that are distributed to all enterprise agents. Users cannot override or delete managed personas.",
    action: "Add Persona",
    headers: ["Name", "Mode", "Model", "Description", "Default", "Status", "Actions"],
    rows: [
      [
        "Code Reviewer",
        { badge: "Primary", tone: "blue" },
        { mono: "anthropic/claude-sonnet-4-5" },
        "Structured pull request reviews",
        "—",
        on,
        edit,
      ],
      [
        "Security Analyst",
        { badge: "Primary", tone: "blue" },
        { badge: "Routed", tone: "cyan" },
        "Routes by message context",
        "Default",
        on,
        edit,
      ],
      [
        "Docs Writer",
        { badge: "Sub-agent", tone: "cyan" },
        { mono: "openai/gpt-5-mini" },
        "Documentation drafts",
        "—",
        off,
        edit,
      ],
    ],
  },
  "mcp-servers": {
    title: "MCP Servers",
    desc: "Configure the Model Context Protocol servers your agents may reach, and govern the tools each one offers. In lockdown mode a developer reaches nothing you have not configured here.",
    action: "Add server",
    headers: ["Server", "Authentication", "Tools", "Status", "Actions"],
    rows: [
      ["GitHub", { badge: "Per-user OAuth", tone: "cyan" }, "12 tools", on, edit],
      ["Issue tracker", { badge: "Shared API key", tone: "blue" }, "8 tools", on, edit],
      [
        "Internal docs search",
        { badge: "None", tone: "gray" },
        "2 tools",
        { badge: "Not approved", tone: "amber" },
        edit,
      ],
    ],
  },
  "declarative-plugins": {
    title: "Plugins",
    desc: "Declarative, sandboxed integrations distributed to every client and the gateway. Tools are described in a YAML manifest and run inside an egress allowlist with no arbitrary code execution.",
    action: "Add Plugin",
    headers: ["Name", "Tools", "Allowed Hosts", "Description", "Status", "Actions"],
    rows: [
      ["status-page", "2", "status.example.com", "Read service status", on, edit],
      ["ticket-lookup", "3", "tickets.example.com", "Look up support tickets", on, edit],
      ["weather", "1", "api.weather.example", "Sample manifest", off, edit],
    ],
  },
  commands: {
    title: "Commands",
    desc: "Configure slash commands available to enterprise agents. These are the only commands available in lockdown mode.",
    action: "Add Command",
    headers: ["Name", "Description", "Template", "Agent / Model", "Actions"],
    rows: [
      ["/review", "Run a structured code review", "Review the changes in $ARGUMENTS…", "build / default", edit],
      ["/triage", "Summarise an incident", "Summarise incident $ARGUMENTS…", "plan / default", edit],
      ["/changelog", "Draft release notes", "Draft release notes for…", "build / default", edit],
    ],
  },
  skills: {
    title: "Skills",
    desc: "Upload reusable prompt templates that agents can invoke via slash commands. Under enterprise lockdown, these are the only skills available.",
    action: "Add Skill",
    headers: ["Name", "Description", "Content", "Status", "Actions"],
    rows: [
      ["pdf-extract", "Extract text from PDF files", "Use this skill when the user asks to read a PDF…", on, edit],
      ["sql-explain", "Explain SQL query plans", "Explain the query plan step by step…", on, edit],
      ["k8s-debug", "Kubernetes troubleshooting", "Work through pod failures in this order…", off, edit],
    ],
  },
  sessions: {
    title: "Session Exports",
    desc: "Sealed, read-only snapshots of sessions shared with a named audience for a limited time.",
    headers: ["Title", "Owner", "Purpose", "Audience", "Status", "Expires", "Messages"],
    rows: [
      [
        "Release plan walkthrough",
        "alex@example.com",
        { badge: "Colleague", tone: "gray" },
        "2 users",
        { badge: "Live", tone: "green" },
        "In 6 days",
        "42",
      ],
      [
        "Build failure analysis",
        "sam@example.com",
        { badge: "Support", tone: "gray" },
        "1 role",
        { badge: "Live", tone: "green" },
        "In 2 days",
        "28",
      ],
      [
        "Onboarding questions",
        "jo@example.com",
        { badge: "Archive", tone: "gray" },
        "Only the owner",
        { badge: "Expired", tone: "gray" },
        "Expired",
        "15",
      ],
    ],
  },
}

export type FField = { label: string; value?: string; on?: boolean; kind?: "toggle" | "select" | "value" }
export type FSection = { name: string; fields: FField[] }
export type FPage = { title: string; desc: string; action?: string; tabs?: readonly string[]; sections: FSection[] }

export const formPages: Record<string, FPage> = {
  "web-search": {
    title: "Web Search Policy",
    desc: "Control which websites and domains AI agents can access via web search and fetch operations.",
    action: "Save",
    sections: [
      { name: "Enable Web Search Policy", fields: [{ label: "Enabled", on: true, kind: "toggle" }] },
      { name: "Filtering Mode", fields: [{ label: "Mode", value: "Block-list", kind: "select" }] },
      { name: "Custom Blocked Domains", fields: [{ label: "Domains", value: "4 domains" }] },
    ],
  },
  security: {
    title: "Security",
    desc: "Configure AI agent security policies — secret detection, prompt injection prevention, allowlists, canary tokens and tool auto-approval.",
    tabs: ["Content Scanning", "Data Protection", "Custom Patterns", "Advanced"],
    sections: [
      { name: "Security Scanning", fields: [{ label: "Enabled", on: true, kind: "toggle" }] },
      {
        name: "Secret Scanning",
        fields: [
          { label: "Enabled", on: true, kind: "toggle" },
          { label: "Redact secrets in AI tool output", on: true, kind: "toggle" },
        ],
      },
      { name: "Prompt Injection Detection", fields: [{ label: "Enabled", on: true, kind: "toggle" }] },
      { name: "Canary Tokens", fields: [{ label: "Enabled", on: false, kind: "toggle" }] },
    ],
  },
  advisor: {
    title: "Advisor",
    desc: "Configure the pre-execution safety gate that reviews high-risk tool calls before agents execute them.",
    sections: [
      { name: "Advisor Safety Gate", fields: [{ label: "Enabled", on: true, kind: "toggle" }] },
      { name: "Sensitivity", fields: [{ label: "Level", value: "Balanced", kind: "select" }] },
      { name: "Check Categories", fields: [{ label: "Enabled categories", value: "5 of 8" }] },
      { name: "Safe Command Bypass", fields: [{ label: "Bypassed categories", value: "3 of 6" }] },
    ],
  },
  memory: {
    title: "Context and sessions",
    desc: "Decide how conversations stay within each model's context window and how long finished conversations are kept.",
    sections: [
      {
        name: "Compaction",
        fields: [
          { label: "Automatic compaction", on: true, kind: "toggle" },
          { label: "Compaction threshold", value: "80%" },
          { label: "Output pruning", on: true, kind: "toggle" },
        ],
      },
      {
        name: "Session lifecycle",
        fields: [
          { label: "Delete local conversations after", value: "90 days" },
          { label: "Delete web app conversations after", value: "Keep" },
        ],
      },
    ],
  },
  settings: {
    title: "Tenant Settings",
    desc: "Manage your organization's tenant configuration.",
    action: "Save Settings",
    tabs: ["General", "Session Exports", "Config Signing", "Enrolled Devices", "Network Proxy", "Data Retention"],
    sections: [
      {
        name: "General",
        fields: [
          { label: "Tenant Name", value: "Example Org" },
          { label: "Slug", value: "example" },
          { label: "PCI mode", on: false, kind: "toggle" },
        ],
      },
      {
        name: "Session timeouts",
        fields: [
          { label: "Admin Console Idle Timeout", value: "30 min" },
          { label: "Admin Console Session Duration", value: "8 hours" },
          { label: "Agent Idle Timeout", value: "60 min" },
          { label: "Agent Session Duration", value: "12 hours" },
        ],
      },
    ],
  },
}
