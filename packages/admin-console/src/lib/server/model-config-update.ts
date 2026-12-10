import { z } from "zod"
import { LlmConfig, ModelTypeSchema } from "@vindcom/platform-core/schemas/llm-config"
import { ModelPricing } from "@vindcom/platform-core/schemas/model-pricing"

export const ModelConfigUpdate = z
  .strictObject({
    providerId: z.string().min(1).max(128),
    modelId: z.string().min(1).max(255),
    modelType: ModelTypeSchema,
    enabled: z.boolean(),
    providerConfig: LlmConfig.ProviderConfigInput,
    allowedRoleIds: z.array(z.string().uuid()),
    pricing: ModelPricing.OverrideInput.nullable().optional(),
    modelOptions: LlmConfig.ModelOptionsInput,
  })
  .partial()

export type ModelConfigUpdate = z.infer<typeof ModelConfigUpdate>
