export type ConflictStrategy = "skip" | "overwrite"

export type ConflictStrategyOption = {
  readonly value: ConflictStrategy
  readonly label: string
  readonly desc: string
}

export const DEFAULT_CONFLICT_STRATEGY: ConflictStrategy = "skip"

export const CONFLICT_STRATEGIES: readonly ConflictStrategyOption[] = [
  { value: "skip", label: "Skip existing", desc: "Only add items and settings that don't already exist" },
  {
    value: "overwrite",
    label: "Replace all",
    desc: "Delete existing items and replace them and existing settings with pack contents",
  },
]

export const SETTINGS_STRATEGY_NOTE =
  "Skip existing keeps settings sections (Security, Web Search and the others) that this organisation already has. Choose Replace all to replace them."

export function settingsSectionBadge(strategy: ConflictStrategy): string {
  return strategy === "overwrite" ? "replaces" : "kept if set"
}

export type ConfigPackImportRequest = {
  readonly yaml: string
  readonly sections: readonly string[]
  readonly strategy: ConflictStrategy
}

export type ConfigPackApplyResult = {
  readonly created: number
  readonly updated: number
  readonly skipped: number
  readonly errors: readonly string[]
  readonly notes?: readonly string[]
}

export function canImportConfigPacks(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return flags?.manage_platform === true
}

export function importRequestBody(
  yaml: string,
  sections: Iterable<string>,
  strategy: ConflictStrategy,
): ConfigPackImportRequest {
  return { yaml, sections: [...new Set(sections)], strategy }
}
