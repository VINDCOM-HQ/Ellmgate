import {
  GATEWAY_SUPPORTED_PROVIDER_IDS,
  type GatewaySupportedProviderId,
} from "@vindcom/platform-core/security/gateway-providers"

export interface ProviderEntry {
  readonly id: GatewaySupportedProviderId
  readonly name: string
  readonly sprite: string | null
  readonly cloud: boolean
  readonly logo?: string
}

const providerDetails: Record<GatewaySupportedProviderId, Omit<ProviderEntry, "id">> = {
  openai: { name: "OpenAI", sprite: "openai", cloud: false, logo: "/logos/providers/openai.svg" },
  anthropic: { name: "Anthropic", sprite: "anthropic", cloud: false, logo: "/logos/providers/anthropic.svg" },
  google: { name: "Google Gemini", sprite: "google", cloud: false, logo: "/logos/providers/google.svg" },
  xai: { name: "xAI", sprite: "xai", cloud: false, logo: "/logos/providers/xai.svg" },
  mistral: { name: "Mistral", sprite: "mistral", cloud: false },
  deepseek: { name: "DeepSeek", sprite: "deepseek", cloud: false },
  cohere: { name: "Cohere", sprite: "cohere", cloud: false },
  groq: { name: "Groq", sprite: "groq", cloud: false },
  cerebras: { name: "Cerebras", sprite: "cerebras", cloud: false },
  perplexity: { name: "Perplexity", sprite: "perplexity", cloud: false },
  togetherai: { name: "Together AI", sprite: "togetherai", cloud: false },
  "fireworks-ai": { name: "Fireworks AI", sprite: "fireworks-ai", cloud: false },
  deepinfra: { name: "DeepInfra", sprite: "deepinfra", cloud: false },
  openrouter: { name: "OpenRouter", sprite: "openrouter", cloud: false },
  vercel: { name: "Vercel AI Gateway", sprite: "vercel", cloud: false },
  ollama: { name: "Ollama", sprite: null, cloud: false, logo: "/logos/providers/ollama.svg" },
  "openai-compatible": { name: "OpenAI-compatible", sprite: null, cloud: false },
  "amazon-bedrock": {
    name: "AWS Bedrock",
    sprite: "amazon-bedrock",
    cloud: true,
    logo: "/logos/providers/amazon-bedrock.svg",
  },
  azure: { name: "Azure OpenAI", sprite: "azure", cloud: true },
  "google-vertex": {
    name: "Google Vertex AI",
    sprite: "google-vertex",
    cloud: true,
    logo: "/logos/providers/google-vertex.svg",
  },
}

export const providers: readonly ProviderEntry[] = GATEWAY_SUPPORTED_PROVIDER_IDS.map((id) => ({
  id,
  ...providerDetails[id],
}))

const byLogoFirst = (a: ProviderEntry, b: ProviderEntry) => Number(!a.logo) - Number(!b.logo)

export const directProviders = [...providers.filter((provider) => !provider.cloud)].sort(byLogoFirst)
export const cloudProviders = [...providers.filter((provider) => provider.cloud)].sort(byLogoFirst)
