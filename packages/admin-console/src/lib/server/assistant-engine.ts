import { generateText, streamText, stepCountIs, type CoreMessage, type Tool } from "ai"
import { type StreamChatResult, type StreamChatUsage } from "./chat-engine"
import { resolveGatewayModel, type GatewayTarget } from "./gateway-model"
import type { AssistantToolContext, AssistantToolName } from "./assistant-tools"
import { buildAssistantToolsForSdk } from "./assistant-tools"

export type { StreamChatUsage, StreamChatResult }

const MAX_TOOL_STEPS = 5

export { MAX_TOOL_STEPS }

export function assistantPrepareStep(stepNumber: number): { toolChoice: "none" } | undefined {
  if (stepNumber >= MAX_TOOL_STEPS - 1) return { toolChoice: "none" }
  return undefined
}

interface StreamAssistantChatInput {
  provider: { id: string; modelId: string; apiConfig: Record<string, unknown> }
  gateway: GatewayTarget
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>
  system: string[]
  abort: AbortSignal
  toolContext: AssistantToolContext
  onDelta: (delta: string) => void
  onToolStart?: (toolName: AssistantToolName) => void
}

export async function streamAssistantChat(input: StreamAssistantChatInput): Promise<StreamChatResult> {
  const systemPrompt = input.system.length > 0 ? input.system.join("\n\n") : undefined
  const messages: CoreMessage[] = input.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }))
  const model = resolveGatewayModel(input.gateway, input.provider.id, input.provider.modelId)
  const tools = buildAssistantToolsForSdk(input.toolContext, input.onToolStart) as Record<string, Tool>

  const result = streamText({
    model,
    messages,
    system: systemPrompt,
    tools,
    stopWhen: stepCountIs(MAX_TOOL_STEPS),
    prepareStep: ({ stepNumber }) => assistantPrepareStep(stepNumber),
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

interface RunCompactionSummaryInput {
  provider: { id: string; modelId: string; apiConfig: Record<string, unknown> }
  gateway: GatewayTarget
  messages: Array<{ role: "user" | "assistant"; content: string }>
  prompt: string
  abort?: AbortSignal
}

export async function runCompactionSummary(
  input: RunCompactionSummaryInput,
): Promise<StreamChatResult & { text: string }> {
  const model = resolveGatewayModel(input.gateway, input.provider.id, input.provider.modelId)
  const messages: CoreMessage[] = [
    ...input.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
    { role: "user", content: input.prompt },
  ]

  const result = await generateText({
    model,
    messages,
    abortSignal: input.abort,
  })

  const providerMeta = result.providerMetadata as Record<string, Record<string, unknown>> | undefined
  const anthropicMeta = providerMeta?.anthropic ?? {}
  const usage = result.usage
  const reasoningTokens =
    ((usage as Record<string, unknown>)?.reasoningTokens as number) ?? (anthropicMeta.reasoningTokens as number) ?? 0
  const cacheReadTokens = (anthropicMeta.cacheReadInputTokens as number) ?? 0
  const cacheWriteTokens = (anthropicMeta.cacheCreationInputTokens as number) ?? 0

  return {
    text: result.text.trim(),
    usage: {
      promptTokens: usage?.inputTokens ?? 0,
      completionTokens: usage?.outputTokens ?? 0,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
    },
    finishReason: result.finishReason ?? "stop",
  }
}
