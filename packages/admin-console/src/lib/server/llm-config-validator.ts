import { validationError } from "@vindcom/platform-core/http/api-error"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { isGatewaySupportedProvider } from "@vindcom/platform-core/security/gateway-providers"
import { logger } from "./server-logger"
import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
import { TrustedCaInspect } from "@vindcom/platform-core/security/trusted-ca-inspect"
import { LlmConfig, ProviderAuthTypeSchema } from "@vindcom/platform-core/schemas/llm-config"

export const UNSUPPORTED_PROVIDER_MESSAGE =
  'This provider is not supported by the gateway. An on-prem runtime (e.g. Ollama) is configured as "openai-compatible" with a Base URL.'

function assertSupportedProviderAuthType(authType: unknown): void {
  if (authType === undefined) return
  if (!ProviderAuthTypeSchema.safeParse(authType).success) {
    throw validationError(
      "providerConfig.authType",
      "This authentication type is not supported. Use an API key or provider-specific credentials.",
    )
  }
}

function validateOllamaSettings(config: Record<string, unknown>, providerId: string | undefined): void {
  const { ollamaTransport: transport, ollamaContextTokens: context, ollamaCaPem: ca, baseURL, apiKey } = config
  if (transport === undefined && context == null && ca == null) return
  if (providerId !== "ollama" || (transport !== undefined && !LlmConfig.OllamaTransport.safeParse(transport).success)) {
    throw validationError("providerConfig.ollamaTransport", "Select a supported transport for Ollama.")
  }
  if (context != null && (transport !== "native" || !LlmConfig.OllamaContextTokens.safeParse(context).success)) {
    throw validationError("providerConfig.ollamaContextTokens", "Native Ollama context must be between 1 and 262144 tokens.")
  }
  if (transport !== "native" && ca == null) return

  const url = typeof baseURL === "string" ? URL.parse(baseURL) : null
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw validationError("providerConfig.baseURL", "Enter the HTTPS URL of the authenticated Ollama proxy.")
  }
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw validationError("providerConfig.apiKey", "Enter the Ollama proxy bearer token.")
  }
  if (ca == null) return
  const parsed = TrustedCa.Pem.safeParse(ca)
  if (!parsed.success || !TrustedCaInspect.evaluate(parsed.data).ok) {
    throw validationError("providerConfig.ollamaCaPem", "Provide one valid public CA certificate in PEM format.")
  }
}

export function validateOllamaEndpointChange(
  existing: Record<string, unknown>,
  next: Record<string, unknown>,
  update: LlmConfig.ProviderConfigInput | undefined,
): void {
  const hasScopedSettings = [existing, next].some((config) =>
    config.ollamaTransport === "native" || typeof config.ollamaCaPem === "string"
  )
  if (!hasScopedSettings) return
  const origin = (value: unknown) => typeof value === "string" ? URL.parse(value)?.origin : undefined
  if (origin(existing.baseURL) === origin(next.baseURL)) return
  if (!update?.apiKey?.trim()) {
    throw validationError("providerConfig.apiKey", "Re-enter the bearer token for the new Ollama origin.")
  }
  if (typeof existing.ollamaCaPem === "string" && update.ollamaCaPem === undefined) {
    throw validationError("providerConfig.ollamaCaPem", "Provide the CA for the new origin or switch to standard trust.")
  }
}

export function validateProviderConfig(config: Record<string, unknown>, providerId?: string): void {
  if (providerId !== undefined && !isGatewaySupportedProvider(providerId)) {
    throw validationError("providerId", UNSUPPORTED_PROVIDER_MESSAGE)
  }

  const authType = config.authType
  assertSupportedProviderAuthType(authType)
  validateOllamaSettings(config, providerId)

  const rawBaseUrl =
    typeof config.baseURL === "string"
      ? config.baseURL
      : typeof config.baseUrl === "string"
        ? config.baseUrl
        : undefined
  if (rawBaseUrl !== undefined && rawBaseUrl.length > 0) {
    assertSafeOutboundUrl(rawBaseUrl, { authType: typeof authType === "string" ? authType : undefined })
    logger.info("llm provider baseUrl accepted", {
      providerId,
      authType: typeof authType === "string" ? authType : undefined,
      baseUrlHost: outboundHost(rawBaseUrl),
    })
  }

  if (authType !== "local") return

  const apiKey = config.apiKey
  if (typeof apiKey !== "string" || apiKey.length === 0) {
    throw validationError(
      "providerConfig.apiKey",
      "Local model runtimes must require authentication. Configure a bearer token and put the runtime (e.g. Ollama) behind a reverse proxy that enforces it (OWASP ASVS V2.10 / PCI DSS Req 8).",
    )
  }

  const baseURL = config.baseURL
  if (typeof baseURL !== "string" || baseURL.length === 0) {
    throw validationError(
      "providerConfig.baseURL",
      "Local auth type requires a Base URL pointing at your deployed runtime.",
    )
  }
}

const NEVER_ALLOWED_HOSTS: ReadonlySet<string> = new Set(["metadata.google.internal", "metadata.goog"])

function localOutboundAllowlist(): Set<string> {
  const raw = process.env.ELLMGATE_OUTBOUND_ALLOWLIST
  if (!raw) return new Set()
  return new Set(
    raw
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h.length > 0),
  )
}

export function assertSafeOutboundUrl(rawUrl: string, opts?: { authType?: string }): void {
  const isLocal = opts?.authType === "local"
  const isOperatorAllowlisted = onPremAllowlistedHost(rawUrl)

  if (!isLocal && !isOperatorAllowlisted) {
    try {
      UrlValidation.assertNotInternal(rawUrl)
    } catch (error) {
      throw validationError(
        "providerConfig.baseURL",
        "Base URL rejected: it must be an HTTPS endpoint that does not resolve to an internal, private, or metadata address (OWASP ASVS V5.2.6). For a private on-prem runtime routed through the gateway, add its host to ELLMGATE_OUTBOUND_ALLOWLIST.",
      )
    }
    return
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw validationError("providerConfig.baseURL", "On-prem runtime Base URL is not a valid URL.")
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw validationError("providerConfig.baseURL", "On-prem runtime Base URL must use http: or https:.")
  }

  const rawHost = parsed.hostname
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
  const lowerHost = host.toLowerCase()

  if (localOutboundAllowlist().has(lowerHost)) return

  if (NEVER_ALLOWED_HOSTS.has(lowerHost) || isMetadataIp(lowerHost)) {
    throw validationError(
      "providerConfig.baseURL",
      "On-prem runtime Base URL must not point to a cloud metadata endpoint.",
    )
  }
}

function onPremAllowlistedHost(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  const rawHost = parsed.hostname
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
  return localOutboundAllowlist().has(host.toLowerCase())
}

function outboundHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname
  } catch {
    return "unparseable"
  }
}

function isMetadataIp(host: string): boolean {
  const mapped = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : host
  const hexGroups = mapped.split(":")
  if (hexGroups.length === 2 && hexGroups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) {
    const high = parseInt(hexGroups[0] as string, 16)
    const low = parseInt(hexGroups[1] as string, 16)
    const dotted = [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff].join(".")
    return dotted === "169.254.169.254"
  }
  return mapped === "169.254.169.254" || mapped === "100.100.100.200"
}
