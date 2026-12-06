import type { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { loadMemoryConfig } from "#lib/server/memory-config-store.ts"

export type AssistantContextPolicy = {
  readonly autoCompaction: boolean
  readonly compactionThresholdPercent: number | null
  readonly compactionModel: MemoryConfig.ModelRef | null
  readonly extractMemories: boolean
}

export function toAssistantContextPolicy(settings: MemoryConfig.Settings): AssistantContextPolicy {
  return {
    autoCompaction: settings.autoCompaction,
    compactionThresholdPercent: settings.compactionThresholdPercent,
    compactionModel: settings.compactionModel,
    extractMemories: settings.personalisationEnabled && settings.autoExtractMemories,
  }
}

export async function loadAssistantContextPolicy(tenantId: string): Promise<AssistantContextPolicy> {
  return toAssistantContextPolicy(await loadMemoryConfig(tenantId))
}
