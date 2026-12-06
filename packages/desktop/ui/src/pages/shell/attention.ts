export type AttentionKind = "permission" | "question"

export const ALERT_COOLDOWN_MS = 5000
export const ALERT_CACHE_LIMIT = 200
export const ALERT_CACHE_TTL_MS = 30 * 60_000

const KINDS: Record<string, AttentionKind> = {
  "approval.requested": "permission",
  "question.requested": "question",
}

export const attentionKindOf = (type: string | undefined): AttentionKind | undefined =>
  type === undefined ? undefined : KINDS[type]

export const alertKey = (directory: string, sessionId: string) => `${directory}:${sessionId}`

export type ViewContext = { currentDir: string; currentSession?: string }

export function isWatchingSession(
  target: { directory: string; sessionId: string; parentId?: string },
  view: ViewContext,
) {
  if (target.directory !== view.currentDir) return false
  return target.sessionId === view.currentSession || target.parentId === view.currentSession
}

export const withinCooldown = (lastAlertedAt: number, now: number, cooldown = ALERT_COOLDOWN_MS) =>
  now - lastAlertedAt < cooldown

export function attentionCopy(kind: AttentionKind) {
  return kind === "permission"
    ? {
        icon: "checklist" as const,
        title: "attention.approval.title" as const,
        description: "attention.approval.body" as const,
      }
    : {
        icon: "bubble-5" as const,
        title: "attention.ask.title" as const,
        description: "attention.ask.body" as const,
      }
}

export const securityNoticeTitle = (type: string) =>
  type === "session.dlp.redacted" ? ("attention.redacted" as const) : ("attention.secretFound" as const)

export const isSecurityNotice = (type: string | undefined) =>
  type === "session.secret.detected" || type === "session.dlp.redacted"

type SecurityNoticeData =
  | { readonly event: "session.dlp.redacted"; readonly data: { readonly redactionCount: number } }
  | {
      readonly event: "session.secret.detected"
      readonly data: {
        readonly reason: "findings" | "policy_unreadable"
        readonly findings: ReadonlyArray<{ readonly line: number }>
      }
    }

export type SecurityNoticeDescription =
  | { readonly key: "attention.redactedCount"; readonly params: { readonly count: string } }
  | { readonly key: "attention.secretLine"; readonly params: { readonly line: string } }
  | { readonly key: "attention.policyUnreadable"; readonly params: Record<string, never> }

export function securityNoticeDescription(notice: SecurityNoticeData): SecurityNoticeDescription | undefined {
  if (notice.event === "session.dlp.redacted") {
    return notice.data.redactionCount > 0
      ? { key: "attention.redactedCount", params: { count: String(notice.data.redactionCount) } }
      : undefined
  }
  if (notice.data.reason === "policy_unreadable") return { key: "attention.policyUnreadable", params: {} }
  const lines = notice.data.findings.map((finding) => finding.line)
  if (lines.length === 0) return undefined
  return { key: "attention.secretLine", params: { line: String(Math.min(...lines)) } }
}

export const ATTACHMENTS_OMITTED_TITLE = "attention.attachmentsOmitted.title" as const

export type AttachmentsOmittedDescription = {
  readonly key: "attention.attachmentsOmitted.body"
  readonly params: { readonly count: string }
}

export function attachmentsOmittedDescription(data: {
  readonly omittedCount: number
}): AttachmentsOmittedDescription | undefined {
  return data.omittedCount > 0
    ? { key: "attention.attachmentsOmitted.body", params: { count: String(data.omittedCount) } }
    : undefined
}

type BudgetNoticeData = {
  readonly scope: "tenant" | "integration_key" | "user" | "role" | "department"
  readonly period: "daily" | "monthly"
  readonly limit: "requests" | "tokens" | "cost"
}

const BUDGET_OWNER = {
  tenant: "attention.budget.tenant",
  integration_key: "attention.budget.integrationKey",
  user: "attention.budget.user",
  role: "attention.budget.role",
  department: "attention.budget.department",
} as const

const BUDGET_PHRASE = {
  daily: {
    requests: "attention.budget.dailyRequests",
    tokens: "attention.budget.dailyTokens",
    cost: "attention.budget.dailyCost",
  },
  monthly: {
    requests: "attention.budget.monthlyRequests",
    tokens: "attention.budget.monthlyTokens",
    cost: "attention.budget.monthlyCost",
  },
} as const

export type BudgetNoticeDescription = {
  readonly key: (typeof BUDGET_OWNER)[keyof typeof BUDGET_OWNER]
  readonly budget: (typeof BUDGET_PHRASE)[keyof typeof BUDGET_PHRASE][keyof (typeof BUDGET_PHRASE)["daily"]]
}

export const BUDGET_NOTICE_TITLE = "attention.budget.title" as const

export function budgetNoticeDescription(notice: BudgetNoticeData): BudgetNoticeDescription {
  return { key: BUDGET_OWNER[notice.scope], budget: BUDGET_PHRASE[notice.period][notice.limit] }
}
