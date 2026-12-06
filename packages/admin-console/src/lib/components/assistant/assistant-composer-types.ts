import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"

export type AssistantModelOption = AssistantApi.ModelOption

export type AssistantStatus = AssistantApi.Status

export function modelSelectionKey(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}

export function selectedModelFromKey(
  models: readonly AssistantModelOption[],
  key: string,
): AssistantModelOption | null {
  return models.find((model) => modelSelectionKey(model.providerId, model.modelId) === key) ?? models[0] ?? null
}
