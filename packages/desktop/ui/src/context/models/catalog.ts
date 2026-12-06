import { DateTime } from "luxon"

export type ModelKey = { providerId: string; modelId: string }
export type Visibility = "show" | "hide"

type Dated = { id: string; family?: string; releaseDate: string; provider: { id: string } }

const RECENT_LIMIT = 5
const FRESH_MONTHS = 6
const LATEST_TAG = "(latest)"

export const modelId = (key: ModelKey) => `${key.providerId}:${key.modelId}`

export function isFreshRelease(releaseDate: string, now: DateTime = DateTime.now()) {
  return Math.abs(DateTime.fromISO(releaseDate).diff(now).as("months")) < FRESH_MONTHS
}

export function newestPerFamily<T extends Dated>(models: readonly T[], now: DateTime = DateTime.now()) {
  const winners = new Map<string, T>()
  models
    .filter((model) => model.family !== undefined && isFreshRelease(model.releaseDate, now))
    .forEach((model) => {
      const slot = `${model.provider.id}\u0000${model.family}`
      const held = winners.get(slot)
      if (!held || model.releaseDate > held.releaseDate) winners.set(slot, model)
    })
  return [...winners.values()].map((model) => ({ providerId: model.provider.id, modelId: model.id }))
}

export function presentName(name: string) {
  return { name: name.replace(LATEST_TAG, "").trim(), latest: name.includes(LATEST_TAG) }
}

export function resolveVisibility(input: {
  explicit: Visibility | undefined
  latest: boolean
  releaseDate: string | undefined
}) {
  if (input.explicit) return input.explicit === "show"
  if (input.latest) return true
  return !input.releaseDate || !DateTime.fromISO(input.releaseDate).isValid
}

export function withRecent(recent: readonly ModelKey[], model: ModelKey, limit = RECENT_LIMIT) {
  const seen = new Set<string>()
  return [model, ...recent]
    .filter((entry) => {
      const id = modelId(entry)
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
    .slice(0, limit)
}
