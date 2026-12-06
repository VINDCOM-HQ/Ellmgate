export interface ProviderConfigPlain {
  apiKey?: string
  baseUrl?: string
  baseURL?: string
  region?: string
  apiVersion?: string
  authType?: string
}

export interface ResolvedProviderCredential {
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
    usable.baseUrl ?? usable.baseURL ?? usable.region ?? (providerId === "amazon-bedrock" ? "us-east-1" : undefined)
  return {
    apiKey: usable.apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    ...(usable.apiVersion ? { apiVersion: usable.apiVersion } : {}),
  }
}
