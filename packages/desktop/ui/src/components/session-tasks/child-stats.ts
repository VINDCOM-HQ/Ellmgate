import { type Timestamp, compareTimestamps, timestampMillis } from "@ellmgate-ai/sdk"

export type ChildSummary = {
  id: string
  title: string
  busy: boolean
  toolCalls: number
  inputTokens: number
  outputTokens: number
  cost: number
  duration: number
}

type MessageLike = {
  id: string
  role: string
  createdAt: Timestamp
  completedAt?: Timestamp
  usage?: { inputTokens?: number; outputTokens?: number }
  cost?: number
}

type SessionLike = { id: string; title: string; parentId?: string; updatedAt: Timestamp }

const assistantTotals = (message: MessageLike) =>
  message.role === "assistant"
    ? {
        input: message.usage?.inputTokens ?? 0,
        output: message.usage?.outputTokens ?? 0,
        cost: message.cost ?? 0,
      }
    : { input: 0, output: 0, cost: 0 }

export function summarizeChild(input: {
  session: Pick<SessionLike, "id" | "title">
  messages: readonly MessageLike[]
  toolCallsIn: (messageId: string) => number
  busy: boolean
}): ChildSummary {
  const totals = input.messages.map(assistantTotals)
  const starts = input.messages.map((message) => timestampMillis(message.createdAt))
  const ends = input.messages.map((message) => timestampMillis(message.completedAt))
  const firstStart = starts.length > 0 ? Math.min(...starts) : 0
  const lastEnd = Math.max(0, ...ends)
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
  return {
    id: input.session.id,
    title: input.session.title,
    busy: input.busy,
    toolCalls: sum(input.messages.map((message) => input.toolCallsIn(message.id))),
    inputTokens: sum(totals.map((entry) => entry.input)),
    outputTokens: sum(totals.map((entry) => entry.output)),
    cost: sum(totals.map((entry) => entry.cost)),
    duration: lastEnd > firstStart ? lastEnd - firstStart : 0,
  }
}

export function childSessions<T extends SessionLike>(sessions: readonly T[], parentId: string): T[] {
  return sessions
    .filter((session) => session.parentId === parentId && session.id !== parentId)
    .toSorted((left, right) => compareTimestamps(right.updatedAt, left.updatedAt))
}

export function compactCount(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(value)
}

export function compactDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.floor((ms % 60_000) / 1000)
  return `${minutes}m${seconds}s`
}
