import type { ToolFailureCode } from "./tool-denial"

export type ToolStatus = "pending" | "running" | "completed" | "error"

export interface ToolInfo {
  name: string
  status: ToolStatus
  title?: string
  output?: string
  error?: string
  failure?: ToolFailureCode
  feedback?: string
  awaitingPermission?: boolean
}

export interface TranscriptPart {
  id: string
  order: number
  kind: "text" | "reasoning" | "tool"
  text?: string
  tool?: ToolInfo
}

export interface TranscriptMessage {
  id: string
  order: number
  role: "user" | "assistant"
  parts: TranscriptPart[]
}

export interface WireBlock {
  id?: unknown
  messageId?: unknown
  sessionId?: unknown
  order?: unknown
  type?: unknown
  text?: unknown
  toolName?: unknown
  progress?: {
    status?: unknown
    title?: unknown
    output?: unknown
    errorMessage?: unknown
    failure?: unknown
    feedback?: unknown
  }
}

export interface WireMessage {
  id?: unknown
  sessionId?: unknown
  role?: unknown
  order?: unknown
  blocks?: unknown
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function orderOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER
}

function byOrder<T extends { order: number }>(left: T, right: T): number {
  return left.order - right.order
}

const TOOL_FAILURES: readonly ToolFailureCode[] = [
  "error",
  "permission_rejected",
  "permission_denied",
  "question_dismissed",
  "policy_denied",
]

function failureOf(value: unknown): ToolFailureCode | undefined {
  return TOOL_FAILURES.find((failure) => failure === value)
}

function toolStatusOf(value: unknown): ToolStatus {
  if (value === "running") return "running"
  if (value === "succeeded") return "completed"
  if (value === "failed") return "error"
  return "pending"
}

export function blockToPart(block: WireBlock): TranscriptPart | undefined {
  const id = str(block.id)
  if (!id) return undefined
  const order = orderOf(block.order)
  const type = str(block.type)
  if (type === "text") return { id, order, kind: "text", text: str(block.text) ?? "" }
  if (type === "reasoning") return { id, order, kind: "reasoning", text: str(block.text) ?? "" }
  if (type !== "tool_call") return undefined
  return {
    id,
    order,
    kind: "tool",
    tool: {
      name: str(block.toolName) ?? "tool",
      status: toolStatusOf(block.progress?.status),
      title: str(block.progress?.title),
      output: str(block.progress?.output),
      error: str(block.progress?.errorMessage),
      failure: failureOf(block.progress?.failure),
      feedback: str(block.progress?.feedback),
    },
  }
}

export function wireToMessage(raw: WireMessage): TranscriptMessage | undefined {
  const id = str(raw.id)
  if (!id) return undefined
  const blocks = Array.isArray(raw.blocks) ? (raw.blocks as WireBlock[]) : []
  const parts = blocks
    .filter((block): block is WireBlock => typeof block === "object" && block !== null)
    .flatMap((block) => {
      const part = blockToPart(block)
      return part ? [part] : []
    })
    .sort(byOrder)
  return { id, order: orderOf(raw.order), role: raw.role === "user" ? "user" : "assistant", parts }
}

export function snapshotToMessages(raw: unknown[]): TranscriptMessage[] {
  return raw
    .filter((item): item is WireMessage => typeof item === "object" && item !== null)
    .flatMap((item) => {
      const message = wireToMessage(item)
      return message ? [message] : []
    })
    .sort(byOrder)
}

export function upsertMessage(messages: TranscriptMessage[], raw: WireMessage): TranscriptMessage[] {
  const id = str(raw.id)
  if (!id) return messages
  const role: TranscriptMessage["role"] = raw.role === "user" ? "user" : "assistant"
  const order = orderOf(raw.order)
  const existing = messages.find((message) => message.id === id)
  if (existing) {
    return messages.map((message) => (message.id === id ? { ...message, role, order } : message)).sort(byOrder)
  }
  return [...messages, { id, order, role, parts: [] }].sort(byOrder)
}

export function upsertBlock(messages: TranscriptMessage[], block: WireBlock): TranscriptMessage[] {
  const messageId = str(block.messageId)
  const part = blockToPart(block)
  if (!messageId || !part) return messages
  const present = messages.some((message) => message.id === messageId)
  const withShell = present
    ? messages
    : [...messages, { id: messageId, order: Number.MAX_SAFE_INTEGER, role: "assistant" as const, parts: [] }]
  return withShell.map((message) =>
    message.id === messageId
      ? { ...message, parts: [...message.parts.filter((existing) => existing.id !== part.id), part].sort(byOrder) }
      : message,
  )
}

export function removeBlock(messages: TranscriptMessage[], messageId: string, blockId: string): TranscriptMessage[] {
  return messages.map((message) =>
    message.id === messageId ? { ...message, parts: message.parts.filter((part) => part.id !== blockId) } : message,
  )
}
