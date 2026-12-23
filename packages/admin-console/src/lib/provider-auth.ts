type ProviderConfig = Record<string, unknown>

function hasApiKey(config: ProviderConfig): boolean {
  return typeof config.apiKey === "string" && config.apiKey.length > 0
}

export function providerHasUsableCredential(config: ProviderConfig): boolean {
  const authType = config.authType
  if (authType === "local") return true
  return hasApiKey(config)
}

export function providerCanCallModel(config: ProviderConfig): boolean {
  return Boolean(config.apiKey || config.baseUrl || config.baseURL)
}

export function modelsWithUsableCredentials<T extends { enabled: boolean; providerId: string }>(
  rows: readonly T[],
  configOf: (row: T) => ProviderConfig,
  hasCredential: (config: ProviderConfig) => boolean = providerHasUsableCredential,
): T[] {
  const usable = rows.filter((row) => row.enabled)
  const providersWithCredentials = new Set(
    usable.filter((row) => hasCredential(configOf(row))).map((row) => row.providerId),
  )
  return usable.filter((row) => providersWithCredentials.has(row.providerId))
}

export function mergeProviderConfigUpdate(existing: ProviderConfig, update: ProviderConfig): ProviderConfig {
  const { ollamaCaPem, ollamaContextTokens, ...config } = { ...existing, ...update }
  return {
    ...config,
    ...(ollamaCaPem == null ? {} : { ollamaCaPem }),
    ...(ollamaContextTokens == null ? {} : { ollamaContextTokens }),
  }
}
