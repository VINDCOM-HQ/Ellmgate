export const EMBEDDING_ADMIN_PROVIDERS = ["openai", "azure", "cohere", "ollama", "openai-compatible"] as const

export function readProviderBaseUrl(providerConfig: Record<string, unknown>): string | undefined {
  const baseUrl = providerConfig.baseURL ?? providerConfig.baseUrl
  return typeof baseUrl === "string" && baseUrl.length > 0 ? baseUrl : undefined
}
