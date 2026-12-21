import type { SessionUsage } from "@ellmgate-ai/sdk"
import { displayName } from "./request-origin"

const CENT = 0.01
const HALF_CENT = 0.005

const counted = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0)

export function formatUsd(value: number): string {
  const amount = counted(value)
  if (amount > 0 && amount < CENT) return "<$0.01"
  return `$${amount.toFixed(2)}`
}

export type CostView = {
  readonly own: string
  readonly total: string
  readonly withSubAgents: boolean
  readonly personas: readonly { readonly persona: string; readonly cost: string }[]
}

export function costView(usage: SessionUsage | undefined): CostView | undefined {
  if (!usage) return undefined
  const personas = usage.byPersona
    .map((entry) => ({ persona: displayName(entry.persona), costUsd: counted(entry.costUsd) }))
    .filter((entry): entry is { persona: string; costUsd: number } => !!entry.persona)
    .toSorted((a, b) => b.costUsd - a.costUsd)
    .map((entry) => ({ persona: entry.persona, cost: formatUsd(entry.costUsd) }))
  return {
    own: formatUsd(usage.own.costUsd),
    total: formatUsd(usage.subtree.costUsd),
    withSubAgents: counted(usage.subtree.costUsd) - counted(usage.own.costUsd) >= HALF_CENT,
    personas,
  }
}
