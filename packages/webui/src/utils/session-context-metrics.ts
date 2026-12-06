import type { ThreadAssistantMessage, ThreadMessage } from "@/types/chat-thread"
import { isCompactionSummaryContent, promptTokensFromUsage } from "@vindcom/platform-core/assistant/context-usage"
import type { ChatProvider, ChatProviderModel } from "@vindcom/platform-core/gateway-api/schemas.gen"

function tokenTotal(msg: ThreadAssistantMessage): number {
  return promptTokensFromUsage({
    input: msg.tokens.input,
    cacheRead: msg.tokens.cache.read,
    cacheWrite: msg.tokens.cache.write,
  })
}

function assistantTextFromParts(parts: { type: string; text?: string }[]): string {
  return parts
    .filter((p) => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text ?? "")
    .join("\n")
}

export type SessionContextMetrics = {
  promptTokens: number
  usagePercent: number | null
  contextLimit: number | undefined
}

export function resolveEffectiveModelSelection(
  data: ChatProvider[] | undefined,
  selection: { providerId: string; modelId: string } | null | undefined,
): { providerId: string; modelId: string } | null {
  if (selection) {
    const bucket = data?.find((p) => p.id === selection.providerId)
    if (bucket?.models[selection.modelId]) return selection
  }
  const first = data?.[0]
  if (!first) return null
  return { providerId: first.id, modelId: first.defaultModelId }
}

export function resolveModelContextLimit(
  data: ChatProvider[] | undefined,
  providerId: string | undefined,
  modelId: string | undefined,
): number | undefined {
  if (!data || !providerId || !modelId) return undefined
  const bucket = data.find((p) => p.id === providerId)
  const model = bucket?.models[modelId] as ChatProviderModel | undefined
  const limit = model?.limit?.context
  if (typeof limit === "number" && limit > 0) return limit
  if (model) return 128_000
  return undefined
}

export function getSessionContextMetrics(
  messages: ThreadMessage[],
  partsByMessageId: Map<string, { type: string; text?: string }[]>,
  contextLimit: number | undefined,
): SessionContextMetrics {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== "assistant") continue
    const assistant = msg
    const parts = partsByMessageId.get(assistant.id) ?? []
    const text = assistantTextFromParts(parts)
    if (isCompactionSummaryContent(text)) continue
    const promptTokens = tokenTotal(assistant)
    if (promptTokens <= 0) continue
    const usagePercent =
      contextLimit && contextLimit > 0 ? Math.min(100, Math.round((promptTokens / contextLimit) * 100)) : null
    return { promptTokens, usagePercent, contextLimit }
  }
  return { promptTokens: 0, usagePercent: null, contextLimit }
}
