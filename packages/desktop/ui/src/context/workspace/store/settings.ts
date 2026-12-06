import type { Settings } from "./types"

export function configuredModelReference(settings: Settings): string | undefined {
  const model = settings?.defaultModel
  return model ? `${model.providerId}/${model.modelId}` : undefined
}
