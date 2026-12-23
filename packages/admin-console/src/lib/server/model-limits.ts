import { ContextPolicy } from "@vindcom/platform-core/schemas/context-policy"
import { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"

export const FALLBACK_GATEWAY_MODEL_LIMIT: LlmConfig.ModelLimit = {
  context: ContextPolicy.UNKNOWN_MODEL_CONTEXT_TOKENS,
  output: 8192,
}

type CatalogueModelMeta = { limit?: unknown } | null | undefined

export function toModelLimit(meta: CatalogueModelMeta): LlmConfig.ModelLimit | undefined {
  const parsed = LlmConfig.ModelLimit.safeParse(meta?.limit)
  if (!parsed.success) return undefined
  const { context, output, input } = parsed.data
  return input === undefined ? { context, output } : { context, output, input }
}

export function configuredModelLimit(
  providerId: string,
  config: Record<string, unknown>,
  catalogue: LlmConfig.ModelLimit | undefined,
): LlmConfig.ModelLimit | undefined {
  if (providerId !== "ollama" || config.ollamaTransport !== "native") return catalogue
  const context = LlmConfig.OllamaContextTokens.safeParse(config.ollamaContextTokens)
  if (!context.success) return catalogue

  const output = Math.min(catalogue?.output ?? FALLBACK_GATEWAY_MODEL_LIMIT.output, Math.floor(context.data / 4))
  const input = catalogue?.input
  return {
    context: context.data,
    output,
    ...(input === undefined ? {} : { input: Math.min(input, context.data - output) }),
  }
}

export function withModelLimit<T extends object>(
  entry: T,
  limit: LlmConfig.ModelLimit | undefined,
): T & { limit?: LlmConfig.ModelLimit } {
  return limit ? { ...entry, limit } : entry
}

export function modelLimitsDigestInput(
  models: readonly { providerId: string; modelId: string; limit: LlmConfig.ModelLimit | undefined }[],
): string[] {
  return models
    .map(({ providerId, modelId, limit }) =>
      [providerId, modelId, limit?.context ?? "", limit?.output ?? "", limit?.input ?? ""].join("\u0000"),
    )
    .sort()
}
