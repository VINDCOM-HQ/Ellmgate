import { z } from "zod"
import { totalTokensFromRow } from "#lib/utils/usage-metrics.ts"

const Count = z.coerce.number().finite().catch(0)

const UserUsageRow = z.object({
  userId: z.string().min(1),
  inputTokens: Count,
  outputTokens: Count,
  reasoningTokens: Count,
  cacheReadTokens: Count,
  cacheWriteTokens: Count,
  costMicroCents: Count,
})

export interface UserUsageTotal {
  tokens: number
  cost: number
}

export interface FleetUsage {
  byUser: ReadonlyMap<string, UserUsageTotal>
  totalTokens: number
  totalCost: number
}

export const EMPTY_FLEET_USAGE: FleetUsage = { byUser: new Map(), totalTokens: 0, totalCost: 0 }

export function fleetUsageFromUserRows(rows: readonly unknown[]): FleetUsage {
  const byUser = new Map<string, UserUsageTotal>()
  let totalTokens = 0
  let totalCost = 0
  for (const raw of rows) {
    const parsed = UserUsageRow.safeParse(raw)
    if (!parsed.success) continue
    const tokens = totalTokensFromRow(parsed.data)
    const cost = Math.max(0, parsed.data.costMicroCents)
    const previous = byUser.get(parsed.data.userId) ?? { tokens: 0, cost: 0 }
    byUser.set(parsed.data.userId, { tokens: previous.tokens + tokens, cost: previous.cost + cost })
    totalTokens += tokens
    totalCost += cost
  }
  return { byUser, totalTokens, totalCost }
}

export function usageForAgent(usage: FleetUsage, agent: { userId: string }): UserUsageTotal {
  return usage.byUser.get(agent.userId) ?? { tokens: 0, cost: 0 }
}
