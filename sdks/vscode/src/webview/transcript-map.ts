import type { ToolFailureCode, ToolRefusalSource } from "./tool-denial"
import { zToolCallBlock } from "@ellmgate-ai/sdk/engine-zod"
import { modelChangesForBlock, type ModelChangeSummary } from "../panel/model-changes"

export type ToolStatus = "pending" | "running" | "completed" | "error"

export interface ToolInfo {
  name: string
  status: ToolStatus
  title?: string
  output?: string
  error?: string
  failure?: ToolFailureCode
  feedback?: string
  refusalSource?: ToolRefusalSource
  policyDetail?: string
  refusalClass?: string
  awaitingPermission?: boolean
}

export interface TranscriptPart {
  id: string
  order: number
  kind: "text" | "reasoning" | "tool"
  text?: string
  tool?: ToolInfo
  changes?: ModelChangeSummary[]
}

export type PolicyStopReason = "policy_blocked" | "policy_block_limit"

export interface TranscriptMessage {
  id: string
  order: number
  role: "user" | "assistant"
  parts: TranscriptPart[]
  policyStop?: PolicyStopReason
  createdAt?: number
  agent?: string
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
    refusalSource?: unknown
    policyDetail?: unknown
    refusalClass?: unknown
  }
}

export interface WireMessage {
  id?: unknown
  sessionId?: unknown
  role?: unknown
  agent?: unknown
  order?: unknown
  blocks?: unknown
  finishReason?: unknown
  createdAt?: unknown
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function timeOf(value: unknown): Pick<TranscriptMessage, "createdAt"> {
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN
  return Number.isFinite(time) ? { createdAt: time } : {}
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

const REFUSAL_SOURCES: readonly ToolRefusalSource[] = ["organisation", "agent", "built_in"]

function refusalSourceOf(value: unknown): ToolRefusalSource | undefined {
  return REFUSAL_SOURCES.find((source) => source === value)
}

function policyStopOf(value: unknown): PolicyStopReason | undefined {
  return value === "policy_blocked" || value === "policy_block_limit" ? value : undefined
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
  const completed = block.progress?.status === "succeeded" ? zToolCallBlock.safeParse(block) : undefined
  const changes = completed?.success ? modelChangesForBlock(completed.data).map((change) => change.summary) : []
  return {
    id,
    order,
    kind: "tool",
    ...(changes.length > 0 ? { changes } : {}),
    tool: {
      name: str(block.toolName) ?? "tool",
      status: toolStatusOf(block.progress?.status),
      title: str(block.progress?.title),
      output: str(block.progress?.output),
      error: str(block.progress?.errorMessage),
      failure: failureOf(block.progress?.failure),
      feedback: str(block.progress?.feedback),
      refusalSource: refusalSourceOf(block.progress?.refusalSource),
      policyDetail: str(block.progress?.policyDetail),
      refusalClass: str(block.progress?.refusalClass),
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
  return {
    id,
    order: orderOf(raw.order),
    role: raw.role === "user" ? "user" : "assistant",
    parts,
    agent: str(raw.agent)?.trim() || undefined,
    policyStop: policyStopOf(raw.finishReason),
    ...timeOf(raw.createdAt),
  }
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
  const agent = str(raw.agent)?.trim() || undefined
  const policyStop = policyStopOf(raw.finishReason)
  const existing = messages.find((message) => message.id === id)
  if (existing) {
    return messages
      .map((message) =>
        message.id === id
          ? { ...message, role, order, agent: agent ?? message.agent, policyStop, ...timeOf(raw.createdAt) }
          : message,
      )
      .sort(byOrder)
  }
  return [...messages, { id, order, role, agent, parts: [], policyStop, ...timeOf(raw.createdAt) }].sort(byOrder)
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

export type TurnPolicyStop = { readonly reason: PolicyStopReason; readonly action: string | undefined }

function organisationClass(part: TranscriptPart): string | undefined {
  const tool = part.tool
  return tool?.status === "error" && tool.refusalSource === "organisation" ? tool.refusalClass : undefined
}

export function policyStops(messages: readonly TranscriptMessage[]): ReadonlyMap<string, TurnPolicyStop> {
  const stops = new Map<string, TurnPolicyStop>()
  const turn: { classes: string[] } = { classes: [] }
  for (const message of messages) {
    if (message.role === "user") {
      turn.classes = []
      continue
    }
    turn.classes = [...turn.classes, ...message.parts.flatMap((part) => organisationClass(part) ?? [])]
    if (message.policyStop) stops.set(message.id, { reason: message.policyStop, action: turn.classes.at(-1) })
  }
  return stops
}
