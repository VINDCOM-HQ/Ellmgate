import z from "zod"

export namespace ModelPricing {
  export const Rates = z
    .object({
      inputPerMillion: z.number().min(0),
      outputPerMillion: z.number().min(0),
      cacheReadPerMillion: z.number().min(0).default(0),
      cacheWritePerMillion: z.number().min(0).default(0),
    })
    .meta({ ref: "ModelPricingRates" })

  export type Rates = z.infer<typeof Rates>

  const Rate = z.number().finite().min(0)

  export const Override = z
    .object({
      inputPerMillion: Rate,
      outputPerMillion: Rate,
      cacheReadPerMillion: Rate.optional(),
      cacheWritePerMillion: Rate.optional(),
    })
    .meta({ ref: "ModelPricingOverride" })

  export type Override = z.infer<typeof Override>

  export const OverrideInput = Override.strict()

  const DOLLARS_TO_MICRO_CENTS = 100_000_000

  export function computeCostMicroCents(
    rates: Rates,
    tokens: {
      input: number
      output: number
      cacheRead?: number
      cacheWrite?: number
    },
  ): number {
    const billableInput = Math.max(0, tokens.input - (tokens.cacheRead ?? 0))
    const inputCost = (billableInput / 1_000_000) * rates.inputPerMillion
    const outputCost = (tokens.output / 1_000_000) * rates.outputPerMillion
    const cacheReadCost = ((tokens.cacheRead ?? 0) / 1_000_000) * rates.cacheReadPerMillion
    const cacheWriteCost = ((tokens.cacheWrite ?? 0) / 1_000_000) * rates.cacheWritePerMillion
    return Math.round((inputCost + outputCost + cacheReadCost + cacheWriteCost) * DOLLARS_TO_MICRO_CENTS)
  }
}
