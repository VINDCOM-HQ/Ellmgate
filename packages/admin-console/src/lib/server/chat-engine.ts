import { streamText, type CoreMessage } from "ai"
import { resolveGatewayModel, type GatewayTarget } from "./gateway-model"

interface ProviderConfig {
  id: string
  modelId: string
  apiConfig: Record<string, unknown>
}

export interface StreamChatUsage {
  promptTokens: number
  completionTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface StreamChatResult {
  usage: StreamChatUsage
  finishReason: string
}

interface StreamChatInput {
  provider: ProviderConfig
  gateway: GatewayTarget
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>
  system: string[]
  abort: AbortSignal
  onDelta: (delta: string) => void
}

export async function streamChat(input: StreamChatInput): Promise<StreamChatResult> {
  const systemPrompt = input.system.length > 0 ? input.system.join("\n\n") : undefined

  const messages: CoreMessage[] = input.messages.map((m) => ({
    role: m.role,
    content: m.content,
  }))

  const model = resolveGatewayModel(input.gateway, input.provider.id, input.provider.modelId)

  const result = streamText({
    model,
    messages,
    system: systemPrompt,
    abortSignal: input.abort,
  })

  for await (const chunk of result.textStream) {
    if (input.abort.aborted) break
    input.onDelta(chunk)
  }

  const [usage, finishReason, providerMeta] = await Promise.all([
    result.usage,
    result.finishReason,
    result.providerMetadata,
  ])

  const meta = providerMeta as Record<string, Record<string, unknown>> | undefined
  const anthropicMeta = meta?.anthropic ?? {}
  const reasoningTokens =
    ((usage as Record<string, unknown>)?.reasoningTokens as number) ?? (anthropicMeta.reasoningTokens as number) ?? 0

  const cacheReadTokens = (anthropicMeta.cacheReadInputTokens as number) ?? 0
  const cacheWriteTokens = (anthropicMeta.cacheCreationInputTokens as number) ?? 0

  return {
    usage: {
      promptTokens: usage?.inputTokens ?? 0,
      completionTokens: usage?.outputTokens ?? 0,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
    },
    finishReason: finishReason ?? "stop",
  }
}
