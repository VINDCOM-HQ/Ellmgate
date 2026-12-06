import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { PricePerTokenAvailability } from "#lib/server/price-per-token-connection.ts"

export const MARKET_INTELLIGENCE_RETRY_AFTER_SECONDS = 300

export const MarketIntelligenceErrorCode = {
  notConfigured: "market_intelligence_not_configured",
  disabled: "market_intelligence_disabled",
  ambiguous: "market_intelligence_ambiguous",
  notLoaded: "market_intelligence_not_loaded",
} as const

export const MARKET_INTELLIGENCE_NOT_LOADED_RETRY_SECONDS = 60

export function marketIntelligenceNotLoaded(): ApiError {
  return new ApiError(
    503,
    "This market data has not been loaded yet. An administrator can refresh it.",
    MarketIntelligenceErrorCode.notLoaded,
    { retryAfterSeconds: MARKET_INTELLIGENCE_NOT_LOADED_RETRY_SECONDS },
  )
}

export function marketIntelligenceNotConfigured(): ApiError {
  return new ApiError(
    503,
    "Price Per Token MCP is not configured. Add it from MCP Servers → Popular integrations.",
    MarketIntelligenceErrorCode.notConfigured,
    { retryAfterSeconds: MARKET_INTELLIGENCE_RETRY_AFTER_SECONDS },
  )
}

export function marketIntelligenceDisabled(): ApiError {
  return new ApiError(
    503,
    "Price Per Token MCP is configured but disabled. Enable it on the MCP Servers page.",
    MarketIntelligenceErrorCode.disabled,
    { retryAfterSeconds: MARKET_INTELLIGENCE_RETRY_AFTER_SECONDS },
  )
}

export function marketIntelligenceAmbiguous(): ApiError {
  return new ApiError(
    409,
    "More than one Price Per Token MCP server is configured. Keep only one.",
    MarketIntelligenceErrorCode.ambiguous,
  )
}

export function marketIntelligenceUnavailable(availability: PricePerTokenAvailability): ApiError {
  return availability.configured ? marketIntelligenceDisabled() : marketIntelligenceNotConfigured()
}
