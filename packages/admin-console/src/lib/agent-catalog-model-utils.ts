import { isAgentChatModelType, resolveModelType } from "@vindcom/platform-core/schemas/llm-config"

export type CatalogModelRow = {
  modelType?: string | null
  modelId: string
}

export function isAgentCatalogModel(model: CatalogModelRow): boolean {
  return isAgentChatModelType(resolveModelType(model.modelType, model.modelId))
}

export function filterAgentCatalogModels<T extends CatalogModelRow>(models: readonly T[]): T[] {
  return models.filter((model) => isAgentCatalogModel(model))
}
