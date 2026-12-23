import type { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"

type OllamaSettings = Pick<LlmConfig.ProviderConfig, "ollamaTransport" | "ollamaContextTokens" | "ollamaCaPem">

export interface ProviderConfigPlain extends OllamaSettings {
  apiKey?: string
  baseUrl?: string
  baseURL?: string
  region?: string
  apiVersion?: string
  authType?: string
}

export interface ResolvedProviderCredential extends OllamaSettings {
  apiKey: string
  baseUrl?: string
  apiVersion?: string
}

export function pickTenantProviderCredential(
  providerId: string,
  configs: readonly ProviderConfigPlain[],
): ResolvedProviderCredential | null {
  const usable = configs.find((plain) => typeof plain.apiKey === "string" && plain.apiKey.length > 0)
  if (!usable?.apiKey) return null
  const baseUrl =
    usable.baseURL ?? usable.baseUrl ?? usable.region ?? (providerId === "amazon-bedrock" ? "us-east-1" : undefined)
  return {
    apiKey: usable.apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    ...(usable.apiVersion ? { apiVersion: usable.apiVersion } : {}),
    ...(providerId === "ollama"
      ? {
          ...(usable.ollamaTransport ? { ollamaTransport: usable.ollamaTransport } : {}),
          ...(usable.ollamaContextTokens ? { ollamaContextTokens: usable.ollamaContextTokens } : {}),
          ...(usable.ollamaCaPem ? { ollamaCaPem: usable.ollamaCaPem } : {}),
        }
      : {}),
  }
}
