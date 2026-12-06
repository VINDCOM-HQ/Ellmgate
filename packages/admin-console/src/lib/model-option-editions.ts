export const BASIC_MODEL_OPTION_KEYS: ReadonlySet<string> = new Set(["isSmallModel", "reasoning", "inputModalities"])

export type ModelOptions = Readonly<Record<string, unknown>>

export function isBasicModelOptionKey(key: string): boolean {
  return BASIC_MODEL_OPTION_KEYS.has(key)
}

export function basicModelOptions(options: ModelOptions): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).filter(([key]) => isBasicModelOptionKey(key)))
}

export function advancedModelOptions(options: ModelOptions): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).filter(([key]) => !isBasicModelOptionKey(key)))
}

export function hasAdvancedModelOptions(options: ModelOptions): boolean {
  return Object.keys(options).some((key) => !isBasicModelOptionKey(key))
}

export function keepStoredAdvancedModelOptions(stored: ModelOptions, submitted: ModelOptions): Record<string, unknown> {
  return { ...advancedModelOptions(stored), ...basicModelOptions(submitted) }
}
