export function conservativeCostMicroCents(
  pricing: Record<string, number> | null,
  inputTokens: number | null,
  outputTokens: number | null,
): number | null {
  if (!pricing || inputTokens == null || outputTokens == null) return null
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0)
    return null
  const rates = [
    pricing.inputPerMillion,
    pricing.outputPerMillion,
    pricing.cacheReadPerMillion ?? 0,
    pricing.cacheWritePerMillion ?? 0,
  ]
  if (rates.some((rate) => !Number.isFinite(rate) || rate < 0)) return null
  const cost = Math.ceil(inputTokens * Math.max(rates[0]!, rates[2]!, rates[3]!) * 100 + outputTokens * rates[1]! * 100)
  return Number.isSafeInteger(cost) && cost >= 0 ? cost : null
}
