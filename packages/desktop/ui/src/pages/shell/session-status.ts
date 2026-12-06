import type { ApprovalRequest, MessageBlock, SessionMessage, TextBlock } from "@ellmgate-ai/sdk"

export type SessionIndicator = "working" | "recoverable" | "permission" | "error" | "unseen" | "idle"

export type IndicatorFlags = {
  working: boolean
  recoverable: boolean
  permission: boolean
  error: boolean
  unseen: boolean
}

const PRECEDENCE: readonly Exclude<SessionIndicator, "idle">[] = [
  "working",
  "recoverable",
  "permission",
  "error",
  "unseen",
]

export const sessionIndicator = (flags: IndicatorFlags): SessionIndicator =>
  PRECEDENCE.find((indicator) => flags[indicator]) ?? "idle"

export function awaitsPermission(
  requests: Record<string, ApprovalRequest[] | undefined> | undefined,
  sessionId: string,
  childIDs: readonly string[] = [],
) {
  return [sessionId, ...childIDs].some((id) => (requests?.[id] ?? []).length > 0)
}

export const isBusyStatus = (status: string | undefined) => status === "busy" || status === "retrying"

export function lastUserAgent(messages: readonly SessionMessage[] | undefined) {
  return messages?.findLast((message) => message.role === "user")?.agent
}

export function promptText(blocks: readonly (MessageBlock | undefined)[] | undefined) {
  const text = blocks?.find(
    (block): block is TextBlock & { type: "text" } => block?.type === "text" && !block.synthetic && !block.ignored,
  )
  return text?.text
}
