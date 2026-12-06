import { z } from "zod"
import { errorCodeOf } from "@vindcom/platform-core/http/error-body"

export const MarketIntelligenceAvailabilitySchema = z.object({
  available: z.boolean(),
  configured: z.boolean(),
  enabled: z.boolean(),
})

export type MarketIntelligenceAvailability = Readonly<z.infer<typeof MarketIntelligenceAvailabilitySchema>>

export function unavailableFromError(body: unknown): MarketIntelligenceAvailability | null {
  switch (errorCodeOf(body)) {
    case "market_intelligence_not_configured":
      return { available: false, configured: false, enabled: false }
    case "market_intelligence_disabled":
      return { available: false, configured: true, enabled: false }
    default:
      return null
  }
}
