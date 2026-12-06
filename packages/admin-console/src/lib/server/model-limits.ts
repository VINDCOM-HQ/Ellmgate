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
