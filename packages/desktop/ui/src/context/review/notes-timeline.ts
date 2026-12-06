export type Timed = { time: number }

export function flattenByTime<T extends Timed>(groups: Record<string, readonly T[] | undefined>) {
  return Object.values(groups)
    .flatMap((entries) => entries ?? [])
    .sort((left, right) => left.time - right.time)
}

export function insertByTime<T extends Timed>(entries: readonly T[], entry: T) {
  const at = entries.findIndex((existing) => existing.time > entry.time)
  return at < 0 ? [...entries, entry] : [...entries.slice(0, at), entry, ...entries.slice(at)]
}
