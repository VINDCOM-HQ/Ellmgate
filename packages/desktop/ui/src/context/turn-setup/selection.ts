import type { EffortPolicy } from "@ellmgate-ai/sdk"
import type { ModelKey } from "../model-availability"

const EFFORT_LADDER = ["off", "low", "medium", "high", "max"] as const

const EFFORT_ALIAS: Readonly<Record<string, string>> = {
  none: "off",
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "max",
  max: "max",
  thinking: "high",
}

export function stepThrough<T>(list: readonly T[], currentIndex: number, direction: 1 | -1) {
  if (list.length === 0) return undefined
  const target = currentIndex + direction
  if (target < 0) return list[list.length - 1]
  return list[target >= list.length ? 0 : target]
}

type OfferedAgent = { readonly name: string; readonly isDefault?: boolean }

export function defaultAgentOf<T extends OfferedAgent>(available: readonly T[]) {
  return available.find((agent) => agent.isDefault === true) ?? available[0]
}

export function requestedAgentName<T extends OfferedAgent>(available: readonly T[], chosen: string | undefined) {
  const match = available.find((agent) => agent.name === chosen)
  if (!match || match === defaultAgentOf(available)) return undefined
  return match.name
}

export function firstOffered(candidates: readonly (ModelKey | undefined)[], isOffered: (key: ModelKey) => boolean) {
  return candidates.find((key): key is ModelKey => !!key && isOffered(key))
}

export function providerCandidates(
  connected: readonly { id: string; models: readonly { id: string }[]; defaultModelId?: string }[],
) {
  return connected.flatMap((provider) => {
    const preferred = provider.defaultModelId
    const first = provider.models[0]
    return [
      preferred ? { providerId: provider.id, modelId: preferred } : undefined,
      first ? { providerId: provider.id, modelId: first.id } : undefined,
    ]
  })
}

function effortRank(variant: string) {
  return (EFFORT_LADDER as readonly string[]).indexOf(EFFORT_ALIAS[variant] ?? variant)
}

export function effortVariants(raw: readonly string[], policy: EffortPolicy | undefined) {
  if (raw.length === 0) return []
  const ceiling = EFFORT_LADDER.indexOf(policy?.maxEffort ?? "max")
  const allowed = raw.filter((variant) => effortRank(variant) <= ceiling)
  const auto = (policy?.allowAuto ?? true) && allowed.length > 0
  return auto ? ["auto", ...allowed] : allowed
}

export function nextVariant(list: readonly string[], current: string | undefined) {
  if (list.length === 0) return { change: false as const }
  if (!current) return { change: true as const, value: list[0] }
  const index = list.indexOf(current)
  const atEnd = index === -1 || index === list.length - 1
  return { change: true as const, value: atEnd ? undefined : list[index + 1] }
}
