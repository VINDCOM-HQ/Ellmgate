import type { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { findModelInfo, type ModelsDevData } from "#lib/server/models-dev.ts"

type ModelRef = { readonly providerId: string; readonly modelId: string }
type CreatedRow = { readonly id: string; readonly createdAt: Date }

export function inCreationOrder<T extends CreatedRow>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
}

function isDefaultCandidate(data: ModelsDevData, providerId: string, modelId: string): boolean {
  const meta = findModelInfo(data, providerId, modelId)
  return meta?.status !== "deprecated" && !meta?.experimental
}

export function providerDefaultModelId(
  data: ModelsDevData,
  providerId: string,
  modelIds: readonly string[],
): string | undefined {
  return modelIds.find((modelId) => isDefaultCandidate(data, providerId, modelId)) ?? modelIds[0]
}

export function providerDefaults(data: ModelsDevData, models: readonly ModelRef[]): ManagedConfigV2.ProviderDefault[] {
  const providerIds = [...new Set(models.map((model) => model.providerId))]
  return providerIds.flatMap((providerId) => {
    const modelIds = models.filter((model) => model.providerId === providerId).map((model) => model.modelId)
    const modelId = providerDefaultModelId(data, providerId, modelIds)
    return modelId === undefined ? [] : [{ providerId, modelId }]
  })
}
