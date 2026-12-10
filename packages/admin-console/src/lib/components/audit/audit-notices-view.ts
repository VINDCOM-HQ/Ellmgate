import { z } from "zod"

export const NOTICE_WINDOW_DAYS = 30

const Count = z.number().int().nonnegative()

const DroppedByKind = z.object({ kind: z.string(), reason: z.string(), dropped: Count })

export const GatewayDropped = z.object({
  events: Count,
  dropped: Count,
  firstDroppedAt: z.string().nullable(),
  lastDroppedAt: z.string().nullable(),
  byKind: z.array(DroppedByKind),
})
export type GatewayDropped = z.infer<typeof GatewayDropped>

const NoticesBody = z.object({ data: z.object({ gatewayDropped: GatewayDropped }) })

export type DroppedReason = {
  readonly reason: string
  readonly label: string
  readonly dropped: number
  readonly explanation: string
  readonly kinds: string
}

const REASONS: Readonly<Record<string, { readonly label: string; readonly explanation: string }>> = {
  outbox_full: {
    label: "Outbox full",
    explanation: "The gateway's audit outbox was full, so it refused new events.",
  },
  undeliverable: {
    label: "Undeliverable",
    explanation: "The console kept refusing these events for 7 days, so the gateway stopped retrying.",
  },
}

const KINDS: Readonly<Record<string, string>> = {
  chat_outcome: "chat outcomes",
  tool_approval: "tool approvals",
  session_delete: "chat deletions",
  session_retention: "retention purges",
}

const REASON_ORDER = ["outbox_full", "undeliverable"]

export function readGatewayDropped(body: unknown): GatewayDropped | null {
  const parsed = NoticesBody.safeParse(body)
  return parsed.success ? parsed.data.data.gatewayDropped : null
}

export function hasGatewayDrops(notice: GatewayDropped | null): notice is GatewayDropped {
  return notice !== null && notice.dropped > 0
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-AU")} ${count === 1 ? one : many}`
}

export function droppedHeadline(notice: GatewayDropped): string {
  return `The gateway dropped ${plural(notice.dropped, "audit event", "audit events")} before the console recorded ${
    notice.dropped === 1 ? "it" : "them"
  } in the last ${NOTICE_WINDOW_DAYS} days.`
}

function when(value: string): string {
  return new Date(value).toLocaleString("en-AU")
}

export function droppedWindowText(notice: GatewayDropped): string | null {
  if (!notice.firstDroppedAt || !notice.lastDroppedAt) return null
  const reports = plural(notice.events, "drop report", "drop reports")
  return `Dropped between ${when(notice.firstDroppedAt)} and ${when(notice.lastDroppedAt)}, from ${reports}.`
}

function reasonRank(reason: string): number {
  const rank = REASON_ORDER.indexOf(reason)
  return rank === -1 ? REASON_ORDER.length : rank
}

export function droppedByReason(notice: GatewayDropped): DroppedReason[] {
  const reasons = [...new Set(notice.byKind.map((entry) => entry.reason))].sort(
    (left, right) => reasonRank(left) - reasonRank(right),
  )
  return reasons.map((reason) => {
    const entries = notice.byKind.filter((entry) => entry.reason === reason)
    const known = REASONS[reason]
    return {
      reason,
      label: known?.label ?? reason,
      explanation: known?.explanation ?? "",
      dropped: entries.reduce((sum, entry) => sum + entry.dropped, 0),
      kinds: entries
        .map((entry) => `${entry.dropped.toLocaleString("en-AU")} ${KINDS[entry.kind] ?? entry.kind}`)
        .join(", "),
    }
  })
}
