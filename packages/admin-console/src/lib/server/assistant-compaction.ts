import { APICallError, RetryError } from "ai"
import { z } from "zod"
import { ASSISTANT_COMPACTION_PROMPT } from "@vindcom/platform-core/assistant/compaction-prompt"
import { ContextPolicy } from "@vindcom/platform-core/schemas/context-policy"
import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"

export type SessionHistoryPart = {
  id: string
  type: string
  content: string | null
  metadata: Record<string, unknown> | null
}

export type SessionHistoryMessage = {
  id: string
  role: string
  sortKey: string
  summary: boolean
  parentMessageId: string | null
  mode: string | null
  finishReason: string | null
  tokensInput: number
  tokensCacheRead: number
  tokensCacheWrite: number
  parts: SessionHistoryPart[]
}

export type CompactionBoundary = {
  summaryMessageId: string
  parentUserMessageId: string
  summaryText: string
}

export type ConversationMessage = {
  role: "user" | "assistant"
  content: string
}

export const DEFAULT_COMPACTION_THRESHOLD = 0.85
export const AUTO_COMPACTION_COOLDOWN_MS = 120_000

const CHARS_PER_TOKEN = 4
const MIN_MESSAGES_TO_KEEP = 4

export function buildCompactionPrompt(): string {
  return ASSISTANT_COMPACTION_PROMPT
}

export function estimateTokenCount(messages: ConversationMessage[]): number {
  let totalChars = 0
  for (const message of messages) {
    totalChars += message.content.length + 16
  }
  return Math.max(0, Math.round(totalChars / CHARS_PER_TOKEN))
}

export function usableContextTokens(contextLimit: number, outputLimit: number): number {
  if (contextLimit <= 0) return 0
  return Math.max(0, contextLimit - outputLimit)
}

export function promptTokensFromMessage(message: SessionHistoryMessage): number {
  return message.tokensInput + message.tokensCacheRead + message.tokensCacheWrite
}

export function compactionThresholdRatio(thresholdPercent: number | null | undefined): number {
  return thresholdPercent == null ? DEFAULT_COMPACTION_THRESHOLD : thresholdPercent / 100
}

export function shouldCompact(input: {
  promptTokens: number
  contextLimit: number
  outputLimit: number
  autoCompaction: boolean
  thresholdPercent?: number | null
}): boolean {
  if (!input.autoCompaction) return false
  const usable = usableContextTokens(input.contextLimit, input.outputLimit)
  if (usable <= 0) return false
  return input.promptTokens > usable * compactionThresholdRatio(input.thresholdPercent)
}

export function preflightOverflowMessage(input: {
  autoCompaction: boolean
  promptTokens: number
  contextLimit: number
  outputLimit: number
}): string | null {
  if (input.autoCompaction) return null
  const usable = usableContextTokens(input.contextLimit, input.outputLimit)
  if (usable <= 0 || input.promptTokens <= usable) return null
  return ContextPolicy.overflowMessage(true)
}

export const CONTEXT_OVERFLOW_CODE = "context_length_exceeded"
const MAX_ERROR_DEPTH = 6

const OpenAiErrorObject = z.object({ code: z.string().nullish() })
const OpenAiErrorEnvelope = z.object({ error: OpenAiErrorObject })

function envelopeCode(value: unknown): string | null {
  const parsed = OpenAiErrorEnvelope.safeParse(value)
  return parsed.success ? (parsed.data.error.code ?? null) : null
}

function responseBodyCode(body: string | undefined): string | null {
  if (!body) return null
  try {
    return envelopeCode(JSON.parse(body))
  } catch {
    return null
  }
}

function gatewayErrorCode(error: unknown, depth: number): string | null {
  if (depth > MAX_ERROR_DEPTH || error === null || error === undefined) return null
  if (APICallError.isInstance(error)) return responseBodyCode(error.responseBody) ?? envelopeCode(error.data)
  if (RetryError.isInstance(error)) return gatewayErrorCode(error.lastError, depth + 1)
  if (error instanceof Error) return gatewayErrorCode(error.cause, depth + 1)
  const streamed = OpenAiErrorObject.safeParse(error)
  return streamed.success ? (streamed.data.code ?? null) : null
}

export function isContextOverflowError(error: unknown): boolean {
  return gatewayErrorCode(error, 0) === CONTEXT_OVERFLOW_CODE
}

export function assistantFailureCode(error: unknown, autoCompaction: boolean): AssistantApi.FailureCode {
  if (!isContextOverflowError(error)) return "assistant_request_failed"
  return autoCompaction ? "context_length_exceeded" : "context_length_exceeded_auto_compaction_off"
}

export function hasValidSummaryText(text: string): boolean {
  return text.trim().length > 0
}

export function messageText(message: SessionHistoryMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.content ?? "")
    .join("\n")
    .trim()
}

export function hasCompactionPart(message: SessionHistoryMessage): boolean {
  return message.parts.some((part) => part.type === "compaction")
}

export function collectSessionHistory(
  rows: Array<{
    id: string
    role: string
    sortKey: string
    summary: boolean
    parentMessageId: string | null
    mode: string | null
    finishReason: string | null
    tokensInput: number
    tokensCacheRead: number
    tokensCacheWrite: number
  }>,
  partsByMessage: Map<string, SessionHistoryPart[]>,
): SessionHistoryMessage[] {
  return rows
    .map((row) => ({
      ...row,
      parts: partsByMessage.get(row.id) ?? [],
    }))
    .sort((left, right) => (left.sortKey > right.sortKey ? 1 : -1))
}

export function findLastValidCompactionBoundary(history: SessionHistoryMessage[]): CompactionBoundary | null {
  const summaries = history.filter((message) => message.summary && message.role === "assistant")
  for (let index = summaries.length - 1; index >= 0; index -= 1) {
    const summaryMessage = summaries[index]
    if (!summaryMessage?.parentMessageId) continue
    const summaryText = messageText(summaryMessage)
    if (!hasValidSummaryText(summaryText)) continue
    const parentUser = history.find((message) => message.id === summaryMessage.parentMessageId)
    if (!parentUser || parentUser.role !== "user" || !hasCompactionPart(parentUser)) continue
    if (summaryMessage.finishReason === "error") continue
    return {
      summaryMessageId: summaryMessage.id,
      parentUserMessageId: parentUser.id,
      summaryText,
    }
  }
  return null
}

export function filterMessagesForCompactionInput(
  history: SessionHistoryMessage[],
  parentUserMessageId: string,
  boundary: CompactionBoundary | null,
): SessionHistoryMessage[] {
  const parentIndex = history.findIndex((message) => message.id === parentUserMessageId)
  if (parentIndex < 0) return []

  let startIndex = 0
  if (boundary) {
    const boundaryUserIndex = history.findIndex((message) => message.id === boundary.parentUserMessageId)
    if (boundaryUserIndex >= 0) startIndex = boundaryUserIndex + 1
  }

  return history.slice(startIndex, parentIndex).filter((message) => !message.summary)
}

export function buildConversationMessages(history: SessionHistoryMessage[]): ConversationMessage[] {
  const boundary = findLastValidCompactionBoundary(history)
  if (!boundary) {
    return history
      .filter((message) => !message.summary)
      .map((message) => ({
        role: message.role as "user" | "assistant",
        content: messageText(message),
      }))
      .filter((message) => message.content.length > 0)
  }

  const parentIndex = history.findIndex((message) => message.id === boundary.parentUserMessageId)
  const tail = history
    .slice(parentIndex + 1)
    .filter((message) => !message.summary)
    .map((message) => ({
      role: message.role as "user" | "assistant",
      content: messageText(message),
    }))
    .filter((message) => message.content.length > 0)

  return [{ role: "assistant", content: boundary.summaryText }, ...tail]
}

export function truncateMessagesForCompactionInput(
  messages: ConversationMessage[],
  usableInput: number,
  promptSuffix: string,
): ConversationMessage[] {
  const suffixTokens = estimateTokenCount([{ role: "user", content: promptSuffix }])
  let working = [...messages]
  let estimated = estimateTokenCount(working) + suffixTokens

  while (working.length > MIN_MESSAGES_TO_KEEP && estimated > Math.floor(usableInput * 0.85)) {
    working = working.slice(1)
    estimated = estimateTokenCount(working) + suffixTokens
  }

  if (working.length < messages.length) {
    const omitted = messages.length - working.length
    return [
      {
        role: "user",
        content: `[Note: ${omitted} earlier messages were omitted because the conversation exceeds this model's context limit. Summarize based on the remaining messages below.]`,
      },
      ...working,
    ]
  }

  return working
}

function compactionBoundaryIndex(history: SessionHistoryMessage[]): number {
  const boundary = findLastValidCompactionBoundary(history)
  if (!boundary) return -1
  return history.findIndex((message) => message.id === boundary.parentUserMessageId)
}

export function lastAssistantPromptTokens(history: SessionHistoryMessage[]): number {
  const stopIndex = compactionBoundaryIndex(history)
  for (let index = history.length - 1; index > stopIndex; index -= 1) {
    const message = history[index]
    if (!message || message.role !== "assistant" || message.summary) continue
    const promptTokens = promptTokensFromMessage(message)
    if (promptTokens > 0) return promptTokens
  }
  return 0
}

export function estimatePromptTokensFallback(history: SessionHistoryMessage[]): number {
  const conversation = buildConversationMessages(history)
  return estimateTokenCount(conversation)
}

export function currentPromptTokens(history: SessionHistoryMessage[]): number {
  return lastAssistantPromptTokens(history) || estimatePromptTokensFallback(history)
}
