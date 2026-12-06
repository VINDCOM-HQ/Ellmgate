import type { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"

export type MemoryConfigAuditDetails = {
  readonly section: "memory"
  readonly before: MemoryConfig.Settings
  readonly after: MemoryConfig.Settings
  readonly changed: readonly (keyof MemoryConfig.Settings)[]
}

function changedKeys(before: MemoryConfig.Settings, after: MemoryConfig.Settings): (keyof MemoryConfig.Settings)[] {
  const keys = Object.keys(after) as (keyof MemoryConfig.Settings)[]
  return keys.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
}

export function buildMemoryConfigAuditDetails(
  before: MemoryConfig.Settings,
  after: MemoryConfig.Settings,
): MemoryConfigAuditDetails {
  return { section: "memory", before, after, changed: changedKeys(before, after) }
}
