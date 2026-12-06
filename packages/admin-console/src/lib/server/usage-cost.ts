export const MICRO_CENTS_PER_USD = 100_000_000

export function microCentsToUsd(microCents: number): number {
  if (!Number.isFinite(microCents)) return 0
  return microCents / MICRO_CENTS_PER_USD
}

export function formatUsageCostUsd(microCents: number): string {
  const usd = microCentsToUsd(microCents)
  if (usd === 0) return "$0.00"
  if (usd >= 0.01) return `$${usd.toFixed(2)}`
  return `$${usd.toFixed(4)}`
}

export function readCostMicroCents(row: Record<string, unknown>): number {
  const value = row.costMicroCents ?? row.cost_micro_cents
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function enrichAssistantCostFields<T extends Record<string, unknown>>(
  row: T,
): T & { costMicroCents: number; costUsd: string } {
  const costMicroCents = readCostMicroCents(row)
  return {
    ...row,
    costMicroCents,
    costUsd: formatUsageCostUsd(costMicroCents),
  }
}

export function assistantCostResponseMeta(): {
  costUnit: "USD"
  costMicroCentsPerUsd: number
} {
  return {
    costUnit: "USD",
    costMicroCentsPerUsd: MICRO_CENTS_PER_USD,
  }
}

export function calculateCostMicroCents(
  pricing: Record<string, number> | null | undefined,
  tokensInput: number,
  tokensOutput: number,
  cacheReadTokens?: number,
  cacheWriteTokens?: number,
): number {
  if (!pricing) return 0

  const inputPerMillion = pricing.inputPerMillion ?? pricing.input ?? 0
  const outputPerMillion = pricing.outputPerMillion ?? pricing.output ?? 0
  const cacheReadPerMillion = pricing.cacheReadPerMillion ?? 0
  const cacheWritePerMillion = pricing.cacheWritePerMillion ?? 0

  const cacheRead = Math.max(0, cacheReadTokens ?? 0)
  const billableInput = Math.max(0, tokensInput - cacheRead)
  const inputCost = Math.round(billableInput * inputPerMillion * 100)
  const outputCost = Math.round(tokensOutput * outputPerMillion * 100)
  const cacheReadCost = Math.round(cacheRead * cacheReadPerMillion * 100)
  const cacheWriteCost = Math.round((cacheWriteTokens ?? 0) * cacheWritePerMillion * 100)

  return inputCost + outputCost + cacheReadCost + cacheWriteCost
}
