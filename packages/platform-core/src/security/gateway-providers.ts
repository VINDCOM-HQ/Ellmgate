export const GATEWAY_SUPPORTED_PROVIDER_IDS = [
  "openai",
  "openai-compatible",
  "ollama",
  "groq",
  "cerebras",
  "deepinfra",
  "mistral",
  "perplexity",
  "togetherai",
  "openrouter",
  "xai",
  "deepseek",
  "vercel",
  "fireworks-ai",
  "anthropic",
  "google",
  "azure",
  "cohere",
  "google-vertex",
  "amazon-bedrock",
] as const

export type GatewaySupportedProviderId = (typeof GATEWAY_SUPPORTED_PROVIDER_IDS)[number]

const GATEWAY_SUPPORTED_PROVIDER_ID_SET: ReadonlySet<string> = new Set(GATEWAY_SUPPORTED_PROVIDER_IDS)

export function isGatewaySupportedProvider(providerId: string): boolean {
  return GATEWAY_SUPPORTED_PROVIDER_ID_SET.has(providerId)
}
