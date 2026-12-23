import z from "zod"
import { TrustedCa } from "./trusted-ca"
import { ModelPricing } from "./model-pricing"

export const ModelTypeSchema = z.enum([
  "llm",
  "embedding",
  "reranker",
  "moderation",
  "stt",
  "tts",
  "realtime-speech",
  "image-generation",
  "video-generation",
])

export type ModelType = z.infer<typeof ModelTypeSchema>

const MODEL_TYPE_SET = new Set<string>(ModelTypeSchema.options)

export function isModelType(value: string): value is ModelType {
  return MODEL_TYPE_SET.has(value)
}

export const ProviderAuthTypeSchema = z.enum(["api_key", "local"])

export type ProviderAuthType = z.infer<typeof ProviderAuthTypeSchema>

function looksLikeEmbeddingModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return (
    normalized.includes("embed") ||
    normalized.includes("nomic-embed") ||
    normalized.includes("arctic-embed") ||
    normalized.includes("mxbai-embed")
  )
}

export function looksLikeRerankerModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return normalized.includes("rerank")
}

export function looksLikeModerationModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return normalized.includes("moderat")
}

export function looksLikeSttModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return normalized.includes("whisper") || normalized.includes("transcrib") || normalized.includes("speech-to-text")
}

export function looksLikeTtsModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return normalized.includes("tts") || normalized.includes("text-to-speech")
}

export function looksLikeRealtimeSpeechModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return normalized.includes("realtime") && (normalized.includes("audio") || normalized.includes("speech"))
}

export function looksLikeImageGenerationModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return (
    normalized.includes("dall-e") ||
    normalized.includes("stable-diffusion") ||
    normalized.includes("image-generator") ||
    normalized.includes("nova-canvas")
  )
}

export function looksLikeVideoGenerationModelId(modelId: string): boolean {
  const normalized = modelId.toLowerCase()
  return normalized.includes("video") || normalized.includes("nova-reel") || normalized.includes("sora")
}

export function inferModelTypeFromModelId(modelId: string): ModelType {
  if (looksLikeEmbeddingModelId(modelId)) return "embedding"
  if (looksLikeRerankerModelId(modelId)) return "reranker"
  if (looksLikeModerationModelId(modelId)) return "moderation"
  if (looksLikeRealtimeSpeechModelId(modelId)) return "realtime-speech"
  if (looksLikeSttModelId(modelId)) return "stt"
  if (looksLikeTtsModelId(modelId)) return "tts"
  if (looksLikeImageGenerationModelId(modelId)) return "image-generation"
  if (looksLikeVideoGenerationModelId(modelId)) return "video-generation"
  return "llm"
}

export function resolveModelType(modelType: string | null | undefined, modelId: string): ModelType {
  if (modelType && isModelType(modelType)) return modelType
  return inferModelTypeFromModelId(modelId)
}

export function isAgentChatModelType(modelType: ModelType): boolean {
  return modelType === "llm"
}

export namespace LlmConfig {
  export const ModelLimit = z
    .object({
      context: z.number().int().positive(),
      output: z.number().int().nonnegative(),
      input: z.number().int().positive().optional(),
    })
    .meta({ ref: "LlmModelLimit" })

  export type ModelLimit = z.infer<typeof ModelLimit>

  export const InputModality = z.enum(["text", "image", "pdf", "audio", "video"])
  export type InputModality = z.infer<typeof InputModality>

  export const ModelOptions = z
    .object({
      maxOutputTokens: z.number().int().positive().optional(),
      temperatureMin: z.number().min(0).max(2).optional(),
      temperatureMax: z.number().min(0).max(2).optional(),
      temperatureDefault: z.number().min(0).max(2).optional(),
      topP: z.number().min(0).max(1).optional(),
      topK: z.number().int().positive().optional(),
      stopSequences: z.array(z.string().min(1).max(100)).max(10).optional(),
      frequencyPenalty: z.number().min(-2).max(2).optional(),
      presencePenalty: z.number().min(-2).max(2).optional(),
      seed: z.number().int().optional(),

      reasoning: z.boolean().optional(),
      isSmallModel: z.boolean().optional(),
      inputModalities: z.array(InputModality).min(1).max(5).optional(),

      responseFormatPolicy: z.enum(["text", "json"]).optional(),

      serviceTier: z.enum(["auto", "default", "flex"]).optional(),
      anthropicInferenceGeo: z.enum(["us", "global"]).optional(),
      bedrockGeoPrefix: z.enum(["global", "us", "us-gov", "eu", "apac", "au", "ca", "jp"]).optional(),

      googleSafetySettings: z
        .array(
          z.object({
            category: z.enum([
              "HARM_CATEGORY_HARASSMENT",
              "HARM_CATEGORY_HATE_SPEECH",
              "HARM_CATEGORY_SEXUALLY_EXPLICIT",
              "HARM_CATEGORY_DANGEROUS_CONTENT",
              "HARM_CATEGORY_CIVIC_INTEGRITY",
            ]),
            threshold: z.enum([
              "HARM_BLOCK_THRESHOLD_UNSPECIFIED",
              "BLOCK_LOW_AND_ABOVE",
              "BLOCK_MEDIUM_AND_ABOVE",
              "BLOCK_ONLY_HIGH",
              "BLOCK_NONE",
              "OFF",
            ]),
          }),
        )
        .optional(),
      mistralSafePrompt: z.boolean().optional(),
      cohereSafetyMode: z.enum(["CONTEXTUAL", "STRICT", "OFF"]).optional(),
    })
    .meta({ ref: "LlmModelOptions" })

  export type ModelOptions = z.infer<typeof ModelOptions>

  export const OllamaTransport = z.enum(["openai-compatible", "native"])
  export const OllamaContextTokens = z.number().int().min(1).max(262_144)

  export const ProviderConfig = z
    .object({
      apiKey: z.string().optional(),
      baseURL: z.string().url().optional(),
      apiVersion: z.string().optional(),
      region: z.string().optional(),
      deploymentName: z.string().optional(),
      extraHeaders: z.record(z.string(), z.string()).default({}),
      authType: ProviderAuthTypeSchema.optional(),
      ollamaTransport: OllamaTransport.optional(),
      ollamaContextTokens: OllamaContextTokens.optional(),
      ollamaCaPem: TrustedCa.Pem.optional(),
    })
    .meta({ ref: "LlmProviderConfig" })

  export const ProviderConfigInput = z.strictObject({
    apiKey: z.string().optional(),
    baseURL: z.string().url().optional(),
    apiVersion: z.string().optional(),
    region: z.string().optional(),
    deploymentName: z.string().optional(),
    extraHeaders: z.record(z.string(), z.string()).optional(),
    authType: ProviderAuthTypeSchema.optional(),
    ollamaTransport: OllamaTransport.optional(),
    ollamaContextTokens: OllamaContextTokens.nullable().optional(),
    ollamaCaPem: TrustedCa.Pem.nullable().optional(),
  })
  export type ProviderConfigInput = z.infer<typeof ProviderConfigInput>

  export const ModelOptionsInput = ModelOptions.strict().extend({
    googleSafetySettings: z
      .array(
        z.strictObject({
          category: ModelOptions.shape.googleSafetySettings.unwrap().element.shape.category,
          threshold: ModelOptions.shape.googleSafetySettings.unwrap().element.shape.threshold,
        }),
      )
      .optional(),
  })
  export type ModelOptionsInput = z.infer<typeof ModelOptionsInput>

  export function maskApiKey(key: string): string {
    if (key.length <= 8) return "***"
    return `${key.slice(0, 3)}...${key.slice(-4)}`
  }

  export function maskProviderConfig(config: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = { ...config }
    const hasApiKey = typeof config.apiKey === "string" && config.apiKey.length > 0
    delete result.apiKey
    delete result.ollamaCaPem
    if (typeof config.ollamaCaPem === "string") result.hasOllamaCa = true
    result.hasApiKey = hasApiKey
    if (config.extraHeaders && typeof config.extraHeaders === "object") {
      const headers = config.extraHeaders as Record<string, unknown>
      result.extraHeaders = Object.fromEntries(Object.keys(headers).map((key) => [key, "[redacted]"]))
    }
    return result
  }

  export type ProviderConfig = z.infer<typeof ProviderConfig>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      providerId: z.string().min(1),
      modelId: z.string().min(1),
      modelType: ModelTypeSchema.default("llm"),
      displayName: z.string().max(255).optional(),
      enabled: z.boolean().default(true),
      providerConfig: ProviderConfig.default({} as unknown as ProviderConfig),
      allowedRoleIds: z.array(z.string().uuid()).default([]),
      maxTokensPerRequest: z.number().int().positive().optional(),
      rateLimitPerMinute: z.number().int().positive().optional(),
      pricing: ModelPricing.Override.optional(),
      modelOptions: ModelOptions.default({}),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "LlmConfig" })

  export type Info = z.infer<typeof Info>

  export const Create = Info.pick({
    providerId: true,
    modelId: true,
    modelType: true,
    displayName: true,
    enabled: true,
    providerConfig: true,
    allowedRoleIds: true,
    maxTokensPerRequest: true,
    rateLimitPerMinute: true,
    pricing: true,
    modelOptions: true,
  })
  export type Create = z.infer<typeof Create>

  export const Update = Create.partial()
  export type Update = z.infer<typeof Update>

  export function forRoles(configs: readonly Info[], roleIds: readonly string[]): Info[] {
    const roleSet = new Set(roleIds)
    return configs.filter(
      (c) => c.enabled && (c.allowedRoleIds.length === 0 || c.allowedRoleIds.some((rid) => roleSet.has(rid))),
    )
  }

  function mergeProviderConfig(target: ProviderConfig, src: ProviderConfig): ProviderConfig {
    const merged = { ...target }
    const stringKeys = [
      "apiKey",
      "baseURL",
      "apiVersion",
      "region",
      "deploymentName",
      "authType",
    ] as const
    for (const key of stringKeys) {
      if (src[key] && !merged[key]) {
        ;(merged as Record<string, unknown>)[key] = src[key]
      }
    }
    if (src.extraHeaders && Object.keys(src.extraHeaders).length > 0) {
      merged.extraHeaders = { ...merged.extraHeaders, ...src.extraHeaders }
    }
    return merged
  }

  export function groupByProvider(
    configs: readonly Info[],
  ): Record<string, { whitelist: string[]; options: ProviderConfig }> {
    const result: Record<string, { whitelist: string[]; options: ProviderConfig }> = {}
    for (const config of configs) {
      result[config.providerId] ??= {
        whitelist: [],
        options: { extraHeaders: {} },
      }
      const entry = result[config.providerId]!
      entry.options = mergeProviderConfig(entry.options, config.providerConfig)
      entry.whitelist.push(config.modelId)
    }
    return result
  }
}
