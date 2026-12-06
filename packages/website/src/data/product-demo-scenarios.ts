export type DemoTool = "edit" | "read" | "bash"

export interface DemoAttachment {
  readonly name: string
  readonly kind: "PDF" | "TXT"
  readonly size: string
}

export interface DemoQuotaLimit {
  readonly name: string
  readonly kind: "cost" | "tokens"
}

export type DemoTurn =
  | { readonly kind: "user"; readonly text: string; readonly attachment?: DemoAttachment }
  | { readonly kind: "assistant"; readonly text: string; readonly seconds: number }
  | {
      readonly kind: "tool"
      readonly tool: DemoTool
      readonly target: string
      readonly outcome: "succeeded" | "blocked"
    }
  | { readonly kind: "policy"; readonly control: "web-search" }
  | { readonly kind: "limit"; readonly limit: DemoQuotaLimit }

export type DemoRuntime = "engine" | "gateway"

export type DemoSurfaceId = "tui" | "desktop" | "vscode" | "web"

export interface DemoSurface {
  readonly id: DemoSurfaceId
  readonly title: string
  readonly runtime: DemoRuntime
}

export const surfaces: readonly DemoSurface[] = [
  { id: "tui", title: "Terminal", runtime: "engine" },
  { id: "desktop", title: "Desktop", runtime: "engine" },
  { id: "vscode", title: "VS Code", runtime: "engine" },
  { id: "web", title: "Web", runtime: "gateway" },
] as const

export function surfaceRuntime(id: DemoSurfaceId): DemoRuntime {
  return surfaces.find((surface) => surface.id === id)?.runtime ?? "engine"
}

export const demoIdentity = {
  email: "alex@example.com",
  displayName: "Alex Example",
  firstName: "Alex",
  initials: "AE",
  model: { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic" },
  workspace: "billing-service",
  sessionId: "sn_01jd4k7q2m9xv3",
  webHost: "ellmgate.example.com",
} as const

export const surfaceAgent: Readonly<Record<DemoSurfaceId, string>> = {
  tui: "build",
  desktop: "build",
  vscode: "build",
  web: "general",
}

export const sessionTitles: Readonly<Record<DemoSurfaceId, readonly string[]>> = {
  tui: [],
  desktop: ["Payments config and rollback", "Release notes draft", "Flaky invoice test"],
  vscode: ["Payments config and rollback", "Release notes draft", "Flaky invoice test"],
  web: ["Payments API changes", "Onboarding checklist", "Q3 planning notes"],
}

export const ENGINE_QUOTA_MESSAGE = "Usage limit reached"

export function webQuotaMessage(limit: DemoQuotaLimit): string {
  const noun = limit.kind === "cost" ? "cost" : "token"
  return `Usage limit reached: the "${limit.name}" ${noun} limit has been exceeded. Contact your administrator to raise it.`
}

const ROLLBACK_SUMMARY =
  "Rollback has 4 steps: pause the deploy, redeploy the previous tag, run the smoke tests, then post in the release channel."

const TEAM_BUDGET: DemoQuotaLimit = { name: "Team monthly budget", kind: "cost" }

const RELEASE_NOTE_PROMPT = "Draft the release note for this rollback"

export type DemoScenarioId = "blocked" | "permitted" | "limit"

export interface DemoScenario {
  readonly id: DemoScenarioId
  readonly title: string
  readonly turns: Readonly<Record<DemoRuntime, readonly DemoTurn[]>>
}

export const scenarios: readonly DemoScenario[] = [
  {
    id: "blocked",
    title: "Tool call blocked",
    turns: {
      engine: [
        { kind: "user", text: "add PAYMENTS_API_URL=https://payments.example.com to config.env" },
        { kind: "tool", tool: "edit", target: "config.env", outcome: "blocked" },
        {
          kind: "assistant",
          text: "Your organisation's tool rules block edits to *.env files, so config.env is unchanged. Add the line yourself or ask an administrator.",
          seconds: 2.1,
        },
      ],
      gateway: [
        { kind: "user", text: "Search the web for this week's changes to the payments API" },
        {
          kind: "assistant",
          text: "I can't search the web from here, so I couldn't check for recent changes. Paste the changelog and I'll summarise it.",
          seconds: 1.8,
        },
        { kind: "policy", control: "web-search" },
      ],
    },
  },
  {
    id: "permitted",
    title: "Permitted work",
    turns: {
      engine: [
        { kind: "user", text: "ok, summarise the rollback steps in docs/runbook.md" },
        { kind: "tool", tool: "read", target: "docs/runbook.md", outcome: "succeeded" },
        { kind: "assistant", text: ROLLBACK_SUMMARY, seconds: 3.4 },
      ],
      gateway: [
        {
          kind: "user",
          text: "Summarise the rollback steps in this runbook",
          attachment: { name: "rollback-runbook.pdf", kind: "PDF", size: "84 KB" },
        },
        { kind: "assistant", text: ROLLBACK_SUMMARY, seconds: 3.9 },
      ],
    },
  },
  {
    id: "limit",
    title: "Usage limit reached",
    turns: {
      engine: [
        { kind: "user", text: RELEASE_NOTE_PROMPT },
        { kind: "limit", limit: TEAM_BUDGET },
      ],
      gateway: [
        { kind: "user", text: RELEASE_NOTE_PROMPT },
        { kind: "limit", limit: TEAM_BUDGET },
      ],
    },
  },
]
